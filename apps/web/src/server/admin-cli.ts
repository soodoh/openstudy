import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  DEFAULT_DATA_DIR,
  ensureUserCollectionSeeded,
  type OpenStudyDatabase,
  openDatabase,
  verifySchemaCompatibility,
} from "@openstudy/db";
import { hashPassword } from "better-auth/crypto";
import { setUserDisabledFromHost, setUserRoleFromHost } from "./admin-users";
import { readInstanceAuthLock, stampInstanceAuthLock } from "./auth-lock";
import { validateEmail, validatePassword } from "./invitations";
import {
  clearRequiredPasswordReset,
  completeRestoredInstance,
  formatRestorePrepReport,
  prepareRestoredInstance,
} from "./restore-prep";

export interface AdminCliIo {
  readonly readStdin?: () => Promise<string>;
  readonly promptHidden?: (prompt: string) => Promise<string>;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

interface ParsedArgs {
  readonly command: string | null;
  readonly flags: ReadonlyMap<string, string | boolean>;
  /** Values of flags that may be given more than once, in argv order. */
  readonly repeated: ReadonlyMap<string, readonly string[]>;
  readonly error?: string;
}

const VALUE_FLAGS = new Set(["--email", "--name", "--user-id", "--password-file"]);
const REPEATABLE_VALUE_FLAGS = new Set(["--require-password-reset"]);
const BOOL_FLAGS = new Set([
  "--password-stdin",
  "--reset-password",
  "--complete",
  "--require-password-reset-all",
  "--help",
  "-h",
]);

function parseArgs(argv: readonly string[]): ParsedArgs {
  const command = argv[0] && !argv[0].startsWith("-") ? argv[0] : null;
  const flags = new Map<string, string | boolean>();
  const repeated = new Map<string, string[]>();

  const start = command ? 1 : 0;
  for (let i = start; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token === "--password" || token.startsWith("--password=")) {
      return {
        command,
        flags,
        repeated,
        error:
          "Passing raw passwords via --password is forbidden; use --password-stdin, --password-file <path>, or an interactive TTY prompt.",
      };
    }

    if (BOOL_FLAGS.has(token)) {
      flags.set(token, true);
      continue;
    }

    if (VALUE_FLAGS.has(token) || REPEATABLE_VALUE_FLAGS.has(token)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("-")) {
        return { command, flags, repeated, error: `Missing value for flag ${token}.` };
      }
      if (REPEATABLE_VALUE_FLAGS.has(token)) {
        repeated.set(token, [...(repeated.get(token) ?? []), value]);
      } else {
        flags.set(token, value);
      }
      i += 1;
      continue;
    }

    return { command, flags, repeated, error: `Unknown argument: ${token}` };
  }

  return { command, flags, repeated };
}

async function defaultReadStdin(): Promise<string> {
  return new Response(Bun.stdin.stream()).text();
}

async function defaultPromptHidden(promptText: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(
      "Interactive password entry requires a TTY. Pass --password-stdin or --password-file <path> instead.",
    );
  }
  process.stderr.write(promptText);
  return new Promise<string>((resolvePromise, rejectPromise) => {
    const chunks: string[] = [];
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();

    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode?.(wasRaw ?? false);
      stdin.pause();
    };

    const onData = (buf: Buffer) => {
      const str = buf.toString("utf8");
      for (const ch of str) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stderr.write("\n");
          resolvePromise(chunks.join(""));
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          process.stderr.write("\n");
          rejectPromise(new Error("Password prompt cancelled."));
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          chunks.pop();
          continue;
        }
        chunks.push(ch);
      }
    };

    stdin.on("data", onData);
  });
}

async function readPasswordSecurely(
  flags: ReadonlyMap<string, string | boolean>,
  io: Required<AdminCliIo>,
): Promise<string> {
  const passwordFile = flags.get("--password-file");
  const passwordStdin = flags.get("--password-stdin") === true;

  if (typeof passwordFile === "string" && passwordStdin) {
    throw new Error("Specify either --password-stdin or --password-file, not both.");
  }

  let raw: string;
  if (typeof passwordFile === "string") {
    if (!isAbsolute(passwordFile)) {
      throw new Error("--password-file must be an absolute path.");
    }
    const stat = statSync(passwordFile);
    if (!stat.isFile()) {
      throw new Error("--password-file must point to a regular file.");
    }
    raw = readFileSync(passwordFile, "utf8");
  } else if (passwordStdin) {
    raw = await io.readStdin();
  } else {
    const first = await io.promptHidden("Enter password: ");
    const confirm = await io.promptHidden("Confirm password: ");
    if (first !== confirm) {
      throw new Error("Passwords do not match.");
    }
    raw = first;
  }

  const password = raw.replace(/(?:\r?\n)+$/, "");
  const validationError = validatePassword(password);
  if (validationError) {
    throw new Error(validationError);
  }
  return password;
}

function upsertLocalCredentialAndRevokeSessions(
  connection: OpenStudyDatabase,
  userId: string,
  passwordHash: string,
  now: number,
): void {
  const credAccount = connection.sqlite
    .query<{ id: string }, [string]>(
      "SELECT id FROM account WHERE user_id = ? AND provider_id = 'credential' LIMIT 1",
    )
    .get(userId);
  if (credAccount) {
    connection.sqlite
      .query("UPDATE account SET password = ?, updated_at = ? WHERE id = ?")
      .run(passwordHash, now, credAccount.id);
  } else {
    connection.sqlite
      .query(
        "INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
      )
      .run(randomUUID(), userId, userId, passwordHash, now, now);
  }
  connection.sqlite.query("DELETE FROM session WHERE user_id = ?").run(userId);
  clearRequiredPasswordReset(connection, userId);
}

function openVerifiedDatabase(env: Record<string, string | undefined>): OpenStudyDatabase {
  const dataDir = (env.OPENSTUDY_DATA_DIR ?? DEFAULT_DATA_DIR).trim();
  const connection = openDatabase({ dataDir });
  try {
    verifySchemaCompatibility(connection);
    return connection;
  } catch (error) {
    connection.close();
    throw error;
  }
}

function printUsage(stdout: (line: string) => void): void {
  stdout(
    [
      "OpenStudy host-only Instance Admin CLI",
      "",
      "Commands:",
      "  create-local-admin   --email <email> [--name <name>] [--password-stdin | --password-file <path>]",
      "  promote-oidc-admin   --user-id <exact-user-id>",
      "  recover-admin        --user-id <exact-user-id> [--reset-password] [--password-stdin | --password-file <path>]",
      "  reset-local-password --user-id <exact-user-id> [--password-stdin | --password-file <path>]",
      "  disable-user         --user-id <exact-user-id>  Ends their sessions and revokes their PATs",
      "  enable-user          --user-id <exact-user-id>  Revoked sessions and PATs stay revoked",
      "  demote-admin         --user-id <exact-user-id>  Makes an Instance Admin a regular User; refuses the last active one",
      "  list-users",
      "  restore-prep         Run on a restored volume before reopening traffic: starts a new sync history, invalidates restored",
      "                       sessions, PATs, invitations, and reset links, and holds the Instance out of traffic until access is reconciled",
      "    [--require-password-reset <user-id>]...  Local mode: refuse sign-in for these Users until their password is reset",
      "    [--require-password-reset-all]           Local mode: the same for every local User",
      "  restore-prep --complete  Lift the restore hold after reconciliation",
    ].join("\n"),
  );
}

export async function runAdminCli(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  customIo?: AdminCliIo,
): Promise<number> {
  const io: Required<AdminCliIo> = {
    readStdin: customIo?.readStdin ?? defaultReadStdin,
    promptHidden: customIo?.promptHidden ?? defaultPromptHidden,
    stdout: customIo?.stdout ?? ((line) => console.log(line)),
    stderr: customIo?.stderr ?? ((line) => console.error(line)),
  };

  const parsed = parseArgs(argv);
  if (parsed.error) {
    io.stderr(`[openstudy:admin] ${parsed.error}`);
    return 1;
  }

  if (!parsed.command || parsed.flags.has("--help") || parsed.flags.has("-h")) {
    printUsage(io.stdout);
    return parsed.command ? 0 : 1;
  }

  let connection: OpenStudyDatabase | null = null;
  try {
    connection = openVerifiedDatabase(env);

    switch (parsed.command) {
      case "create-local-admin": {
        const rawEmail = parsed.flags.get("--email");
        if (typeof rawEmail !== "string") {
          throw new Error("create-local-admin requires --email <email>.");
        }
        const email = validateEmail(rawEmail);
        if (!email) {
          throw new Error("Invalid email address.");
        }

        const rawName = parsed.flags.get("--name");
        const name = typeof rawName === "string" && rawName.trim() ? rawName.trim() : email;

        const lock = readInstanceAuthLock(connection);
        if (lock.authMode === "oidc") {
          throw new Error(
            'Instance is configured for OIDC mode. Use "promote-oidc-admin --user-id <id>" after the intended admin signs in via OIDC.',
          );
        }

        const existingAdmin = connection.sqlite
          .query<{ id: string }, []>(
            "SELECT id FROM user WHERE role = 'admin' AND disabled_at IS NULL LIMIT 1",
          )
          .get();
        if (existingAdmin) {
          throw new Error(
            'An active Instance Admin already exists. Use "recover-admin" for lockout recovery.',
          );
        }

        const existingEmail = connection.sqlite
          .query<{ id: string }, [string]>("SELECT id FROM user WHERE lower(email) = ? LIMIT 1")
          .get(email);
        if (existingEmail) {
          throw new Error("A User with that email already exists.");
        }

        const password = await readPasswordSecurely(parsed.flags, io);
        const passwordHash = await hashPassword(password);

        const userId = randomUUID();
        const accountId = randomUUID();
        const now = Date.now();

        const tx = connection.sqlite.transaction(() => {
          if (lock.authMode === null) {
            stampInstanceAuthLock(connection as OpenStudyDatabase, { mode: "local" });
          }
          (connection as OpenStudyDatabase).sqlite
            .query(
              "INSERT INTO user (id, name, email, email_verified, image, role, disabled_at, created_at, updated_at) VALUES (?, ?, ?, 0, NULL, 'admin', NULL, ?, ?)",
            )
            .run(userId, name, email, now, now);
          (connection as OpenStudyDatabase).sqlite
            .query(
              "INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
            )
            .run(accountId, userId, userId, passwordHash, now, now);
          ensureUserCollectionSeeded(connection as OpenStudyDatabase, userId, { now });
        });
        tx();

        io.stdout(
          `[openstudy:admin] Created initial local Admin (user_id=${userId}, email=${email}).`,
        );
        return 0;
      }

      case "promote-oidc-admin": {
        const userId = parsed.flags.get("--user-id");
        if (typeof userId !== "string" || !userId.trim()) {
          throw new Error("promote-oidc-admin requires --user-id <exact-user-id>.");
        }

        const lock = readInstanceAuthLock(connection);
        if (lock.authMode !== "oidc") {
          throw new Error("promote-oidc-admin can only be used on an OIDC-mode Instance.");
        }

        const target = connection.sqlite
          .query<{ id: string; email: string; role: string; disabled_at: number | null }, [string]>(
            "SELECT id, email, role, disabled_at FROM user WHERE id = ? LIMIT 1",
          )
          .get(userId.trim());
        if (!target) {
          throw new Error(`No User found with exact ID "${userId.trim()}".`);
        }
        if (target.disabled_at !== null) {
          throw new Error(
            `User "${target.id}" is disabled; use "recover-admin --user-id ${target.id}" to re-enable and promote.`,
          );
        }

        const oidcAccount = connection.sqlite
          .query<{ id: string }, [string]>(
            "SELECT id FROM account WHERE user_id = ? AND provider_id = 'oidc' LIMIT 1",
          )
          .get(target.id);
        if (!oidcAccount) {
          throw new Error(`User "${target.id}" does not have a bound OIDC identity.`);
        }

        connection.sqlite
          .query("UPDATE user SET role = 'admin', updated_at = ? WHERE id = ?")
          .run(Date.now(), target.id);

        io.stdout(
          `[openstudy:admin] Promoted OIDC User to Instance Admin (user_id=${target.id}, email=${target.email}).`,
        );
        return 0;
      }

      case "recover-admin": {
        const userId = parsed.flags.get("--user-id");
        if (typeof userId !== "string" || !userId.trim()) {
          throw new Error("recover-admin requires --user-id <exact-user-id>.");
        }

        const resetPassword = parsed.flags.get("--reset-password") === true;
        const lock = readInstanceAuthLock(connection);

        const target = connection.sqlite
          .query<{ id: string; email: string }, [string]>(
            "SELECT id, email FROM user WHERE id = ? LIMIT 1",
          )
          .get(userId.trim());
        if (!target) {
          throw new Error(`No User found with exact ID "${userId.trim()}".`);
        }

        let passwordHash: string | null = null;
        if (resetPassword) {
          if (lock.authMode !== "local") {
            throw new Error(
              "--reset-password is only valid in local mode; OIDC credentials are managed by the IdP.",
            );
          }
          const newPassword = await readPasswordSecurely(parsed.flags, io);
          passwordHash = await hashPassword(newPassword);
        }

        const now = Date.now();
        const tx = connection.sqlite.transaction(() => {
          (connection as OpenStudyDatabase).sqlite
            .query(
              "UPDATE user SET role = 'admin', disabled_at = NULL, updated_at = ? WHERE id = ?",
            )
            .run(now, target.id);

          if (passwordHash !== null) {
            upsertLocalCredentialAndRevokeSessions(
              connection as OpenStudyDatabase,
              target.id,
              passwordHash,
              now,
            );
          }
        });
        tx();

        io.stdout(
          `[openstudy:admin] Recovered Instance Admin access (user_id=${target.id}, email=${target.email}, password_reset=${resetPassword}).`,
        );
        return 0;
      }

      case "reset-local-password": {
        const userId = parsed.flags.get("--user-id");
        if (typeof userId !== "string" || !userId.trim()) {
          throw new Error("reset-local-password requires --user-id <exact-user-id>.");
        }

        const lock = readInstanceAuthLock(connection);
        if (lock.authMode !== "local") {
          throw new Error("reset-local-password is only valid in local mode.");
        }

        const target = connection.sqlite
          .query<{ id: string; email: string }, [string]>(
            "SELECT id, email FROM user WHERE id = ? LIMIT 1",
          )
          .get(userId.trim());
        if (!target) {
          throw new Error(`No User found with exact ID "${userId.trim()}".`);
        }

        const newPassword = await readPasswordSecurely(parsed.flags, io);
        const passwordHash = await hashPassword(newPassword);
        const now = Date.now();

        const tx = connection.sqlite.transaction(() => {
          upsertLocalCredentialAndRevokeSessions(
            connection as OpenStudyDatabase,
            target.id,
            passwordHash,
            now,
          );
        });
        tx();

        io.stdout(
          `[openstudy:admin] Reset local password and revoked active sessions (user_id=${target.id}, email=${target.email}).`,
        );
        return 0;
      }

      case "disable-user":
      case "enable-user": {
        const command = parsed.command;
        const userId = parsed.flags.get("--user-id");
        if (typeof userId !== "string" || !userId.trim()) {
          throw new Error(`${command} requires --user-id <exact-user-id>.`);
        }
        const disabled = command === "disable-user";
        const result = setUserDisabledFromHost(connection, userId.trim(), disabled);
        if (!result.ok) throw new Error(result.error);
        const { id, email } = result.user;
        io.stdout(
          disabled
            ? `[openstudy:admin] Disabled User and ended their sessions and personal access tokens (user_id=${id}, email=${email}).`
            : `[openstudy:admin] Enabled User; they can sign in again but need new personal access tokens (user_id=${id}, email=${email}).`,
        );
        return 0;
      }

      case "demote-admin": {
        const userId = parsed.flags.get("--user-id");
        if (typeof userId !== "string" || !userId.trim()) {
          throw new Error("demote-admin requires --user-id <exact-user-id>.");
        }
        const result = setUserRoleFromHost(connection, userId.trim(), "user");
        if (!result.ok) throw new Error(result.error);
        const { id, email, role } = result.user;
        io.stdout(
          role === "admin"
            ? `[openstudy:admin] Demoted Instance Admin to User (user_id=${id}, email=${email}).`
            : `[openstudy:admin] User is not an Instance Admin; nothing changed (user_id=${id}, email=${email}).`,
        );
        return 0;
      }

      case "list-users": {
        const rows = connection.sqlite
          .query<
            {
              id: string;
              email: string;
              role: string;
              disabled_at: number | null;
              email_verified: number;
            },
            []
          >("SELECT id, email, role, disabled_at, email_verified FROM user ORDER BY created_at ASC")
          .all();

        if (rows.length === 0) {
          io.stdout("(no users)");
          return 0;
        }

        for (const row of rows) {
          const status = row.disabled_at === null ? "active" : "disabled";
          io.stdout(
            `user_id=${row.id} email=${row.email} role=${row.role} status=${status} email_verified=${Boolean(row.email_verified)}`,
          );
        }
        return 0;
      }

      case "restore-prep": {
        const resetUserIds = parsed.repeated.get("--require-password-reset") ?? [];
        const resetAll = parsed.flags.get("--require-password-reset-all") === true;
        if (parsed.flags.get("--complete") === true) {
          if (resetUserIds.length > 0 || resetAll) {
            throw new Error(
              "restore-prep --complete does not take --require-password-reset flags; run restore-prep with them first.",
            );
          }
          io.stdout(
            completeRestoredInstance(connection)
              ? "[openstudy:admin] Restore hold lifted; the next startup admits traffic."
              : "[openstudy:admin] No restore hold is in place.",
          );
          return 0;
        }
        if (resetUserIds.length > 0 && resetAll) {
          throw new Error(
            "Pass either --require-password-reset <user-id> or --require-password-reset-all, not both.",
          );
        }
        const report = prepareRestoredInstance(connection, {
          requirePasswordReset: resetAll ? "all-local" : resetUserIds,
        });
        for (const line of formatRestorePrepReport(report)) io.stdout(`[openstudy:admin] ${line}`);
        return 0;
      }

      default:
        io.stderr(`[openstudy:admin] Unknown command "${parsed.command}".`);
        printUsage(io.stderr);
        return 1;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`[openstudy:admin] Error: ${message}`);
    return 1;
  } finally {
    connection?.close();
  }
}

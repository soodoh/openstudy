import { createFileRoute } from "@tanstack/react-router";
import { formatPageTitle } from "../lib/page-title";
import { SignOutScreen } from "../offline/sign-out";

export const Route = createFileRoute("/sign-out")({
  headers: () => ({ "cache-control": "no-store" }),
  head: () => ({ meta: [{ title: formatPageTitle("Sign out") }] }),
  component: SignOutScreen,
});

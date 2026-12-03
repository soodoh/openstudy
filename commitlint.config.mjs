const KEBAB_SCOPE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export default {
  extends: ["@commitlint/config-conventional"],
  plugins: [
    {
      rules: {
        "scope-kebab-alphanumeric": ({ scope }) => {
          if (!scope) {
            return [true];
          }
          return [
            KEBAB_SCOPE_RE.test(scope),
            "scope must be lowercase alphanumeric kebab-case (e.g. e2e, anki-interop)",
          ];
        },
      },
    },
  ],
  rules: {
    "scope-kebab-alphanumeric": [2, "always"],
  },
};

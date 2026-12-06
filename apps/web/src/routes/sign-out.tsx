import { createFileRoute } from "@tanstack/react-router";
import { SignOutScreen } from "../offline/sign-out";

export const Route = createFileRoute("/sign-out")({
  headers: () => ({ "cache-control": "no-store" }),
  component: SignOutScreen,
});

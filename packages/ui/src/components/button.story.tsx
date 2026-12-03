import { useState } from "react";
import { Button, type ButtonProps } from "./button";

export function Primary() {
  return <Button>Start studying</Button>;
}

export function Interactive() {
  const [clicks, setClicks] = useState(0);

  return (
    <>
      <Button onClick={() => setClicks((count) => count + 1)}>Review card</Button>
      <form hidden>
        <input data-testid="click-count" readOnly value={String(clicks)} />
      </form>
    </>
  );
}

export function Parametric({
  label = "Good",
  variant = "default",
}: {
  label?: string;
  variant?: ButtonProps["variant"];
}) {
  return <Button variant={variant}>{label}</Button>;
}

export function Disabled() {
  return <Button disabled>Syncing...</Button>;
}

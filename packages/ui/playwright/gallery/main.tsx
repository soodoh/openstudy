import type { ComponentType } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import "../../src/styles/theme.css";

type StoryComponent = ComponentType<Record<string, unknown>>;
type StoryModule = Record<string, unknown>;

declare global {
  interface Window {
    mount: (params: { story: string; props?: Record<string, unknown> }) => Promise<void>;
    unmount: () => Promise<void>;
  }
}

const stories = import.meta.glob<StoryModule>("../../src/**/*.story.{tsx,jsx}");

function normalizeFileId(filePath: string): string {
  return filePath.replace(/^(\.\.\/)+src\//, "").replace(/\.story\.\w+$/, "");
}

async function resolveStory(storyId: string): Promise<StoryComponent | undefined> {
  const separatorIndex = storyId.lastIndexOf("/");
  if (separatorIndex === -1) {
    return undefined;
  }
  const pathPart = storyId.slice(0, separatorIndex);
  const exportName = storyId.slice(separatorIndex + 1);

  const matchingFile = Object.keys(stories).find((file) => {
    const normalized = normalizeFileId(file);
    return normalized === pathPart || normalized.endsWith(`/${pathPart}`);
  });
  if (!matchingFile) {
    return undefined;
  }

  const loader = stories[matchingFile];
  if (!loader) {
    return undefined;
  }

  const mod = await loader();
  const candidate = mod[exportName] ?? mod.default;
  return typeof candidate === "function" ? (candidate as StoryComponent) : undefined;
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Story gallery requires a #root element");
}

let root: Root | undefined;

window.mount = async ({ story, props }) => {
  const Story = await resolveStory(story);
  if (!Story) {
    throw new Error(`Unknown story: ${story}`);
  }
  root ??= createRoot(rootElement);
  flushSync(() => {
    root?.render(<Story {...(props ?? {})} />);
  });
};

function resetGalleryEnvironment(): void {
  try {
    window.localStorage.clear();
  } catch {
    // Ignore storage access errors
  }
  try {
    window.sessionStorage.clear();
  } catch {
    // Ignore storage access errors
  }
  const rootEl = document.documentElement;
  rootEl.classList.remove("dark");
  rootEl.removeAttribute("data-theme-preference");
  rootEl.removeAttribute("data-resolved-theme");
  rootEl.style.colorScheme = "";
}

window.unmount = async () => {
  root?.unmount();
  root = undefined;
  resetGalleryEnvironment();
};

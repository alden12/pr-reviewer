import { flushSync } from "react-dom";

/**
 * Run a change that shrinks or grows the page (collapsing a file, marking it viewed) without the view jumping: note
 * where the first file reaching into the screen sits, make the change at once, and scroll so that file sits where it
 * was. Collapsing a file the reader is part-way through moves its header back to where it was on screen; collapsing
 * one far above leaves what was being read in place.
 */
export function keepingPlace(change: () => void): void {
  const files = () => [...document.querySelectorAll<HTMLElement>("section.file[id]")];
  // Below the sticky toolbar, which covers the top of the page.
  const top = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--toolbar-h")) || 0;
  const anchor = files().find((file) => file.getBoundingClientRect().bottom > top);
  const before = anchor?.getBoundingClientRect().top;
  flushSync(change);
  if (anchor === undefined || before === undefined || !anchor.isConnected) return;
  const moved = anchor.getBoundingClientRect().top - before;
  if (moved !== 0) window.scrollBy(0, moved);
}

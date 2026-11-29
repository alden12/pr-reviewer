/**
 * Inside attraverso's viewer: the viewer shows this app's page in its main area, in a frame (VIEW-74.1).
 * The app is its standalone self there, the PR list and a review linking to each other inside the frame; what differs
 * is what main.tsx and the styles do with that (other sites' links open in a new tab, no link back to the plan).
 */

/**
 * Whether this page is in attraverso's viewer: framed, which is the only way the viewer shows it. Asked of the window
 * rather than the URL, since following a link inside the frame (to a review, back to the list) drops the query.
 */
export const inViewer = (): boolean => window.self !== window.top;

/** A review's link from the home page. */
export const reviewHref = (name: string): string => `?review=${encodeURIComponent(name)}`;

const BACK = "reviewer.back";

/**
 * The viewer page this was opened from, as the viewer passes it (`?back=`): its project and its write token, which a
 * bare `/` would lose. Kept for the tab's session, since opening a review and coming back drops the query; only a path
 * on this host is taken.
 */
export function cameFrom(): string | null {
  const read = (): string | null => {
    const passed = new URLSearchParams(window.location.search).get("back");
    try {
      if (passed !== null) sessionStorage.setItem(BACK, passed);
      return passed ?? sessionStorage.getItem(BACK);
    } catch {
      return passed;
    }
  };
  const back = read();
  // A path on this host: `//x` and `/\x` would both leave it.
  return back !== null && /^\/(?![/\\])/.test(back) ? back : null;
}

/**
 * The viewer's write token, from the page this was opened from (`cameFrom`, which carries it as `t=`): inside
 * attraverso's viewer the reviewer's writes (the reading log) need it as core's own do. None when opened any other way,
 * which the standalone server and the dev server don't ask for.
 */
export const writeToken = (): string | null => {
  const back = cameFrom();
  return back === null ? null : new URL(back, window.location.origin).searchParams.get("t");
};

/**
 * Inside the viewer's frame, a link to another site (a PR on GitHub) opens in a new tab: GitHub refuses to be framed,
 * and the viewer is what the reader came from. Links within this app stay in the frame.
 */
export function openOtherSitesInNewTab(): void {
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (link !== null && new URL(link.href, window.location.href).origin !== window.location.origin) {
      link.target = "_blank";
      link.rel = "noopener";
    }
  });
}

// Print CSS hides the handoff unless its own button has just verified it.
// beforeprint cannot wait for an asynchronous permission or revision check.
export async function printVerifiedHandoff(element: HTMLElement) {
  element.setAttribute("data-verified-print", "");
  try {
    await window.print();
  } finally {
    element.removeAttribute("data-verified-print");
  }
}

import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";

// Hold the simulated print dialog open until Chromium has written the PDF.
// The application alone must enable printing, after a real server check.
export async function verifyHandoffPrint(page: Page, button: Locator, outputPath: string) {
  const instructions = page.locator("[data-print-instructions]");
  const handoff = page.locator("[data-case-id], [data-member-day] h1");
  const verified = page.locator("[data-verified-print]");
  await button.waitFor();
  assert.equal(await handoff.count(), 1);
  assert.equal(await verified.count(), 0);
  const checkPrintMedia = async (allowed: boolean) => {
    await page.emulateMedia({ media: "print" });
    assert.equal(await instructions.isVisible(), !allowed, "Unexpected print instructions visibility");
    assert.equal(await handoff.isVisible(), allowed, "Unexpected handoff visibility in print");
  };

  try {
    await checkPrintMedia(false);
    await page.emulateMedia({ media: "screen" });
    await page.evaluate(() => {
      const original = window.print;
      let close: (() => void) | undefined;
      window.print = () => new Promise<void>(resolve => {
        close = resolve;
        document.body.dataset.testPrintDialog = "open";
      });
      window.addEventListener("test-close-print-dialog", () => {
        window.print = original;
        delete document.body.dataset.testPrintDialog;
        close?.();
      }, { once: true });
    });
    try {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.request().method() === "GET"
          && /^\/api\/workspaces\/[^/]+\/(practices|member-day)$/.test(new URL(r.url()).pathname)),
        button.click(),
      ]);
      assert.equal(response.status(), 200);
      await page.locator('body[data-test-print-dialog="open"]').waitFor({ state: "attached" });
      assert.equal(await verified.count(), 1);
      await checkPrintMedia(true);
      await page.pdf({
        path: outputPath, format: "A4", printBackground: true,
        margin: { top: "9mm", right: "9mm", bottom: "9mm", left: "9mm" },
      });
    } finally {
      await page.evaluate(() => { window.dispatchEvent(new Event("test-close-print-dialog")); });
    }
    await verified.waitFor({ state: "detached" });
    await checkPrintMedia(false);
  } finally {
    await page.emulateMedia({ media: null });
  }
  console.log("Verified print restrictions, fresh handoff and cleanup", outputPath);
}

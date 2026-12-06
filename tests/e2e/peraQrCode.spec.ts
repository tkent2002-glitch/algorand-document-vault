import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test("Pera renders a scannable mobile QR under the deployed CSP", async ({ page }) => {
  const csp = readFileSync("public/_headers", "utf8").split("\n").find(line => line.trim().startsWith("Content-Security-Policy:"))!.trim().slice("Content-Security-Policy:".length).trim()
    // This test server is HTTP; keep all resource restrictions, but do not
    // upgrade localhost asset URLs to an HTTPS server that does not exist.
    .replace(/;?\s*upgrade-insecure-requests/, "");
  await page.route("http://127.0.0.1:4180/", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": csp } });
  });
  await page.route("https://wc.perawallet.app/config.json", route => route.fulfill({ contentType: "application/json", body: "{}" }));
  await page.route("https://fonts.googleapis.com/**", route => route.fulfill({ contentType: "text/css", body: "" }));
  // qr-code-styling reads the embedded logo using XHR before drawing modules.
  // data: in img-src alone does not authorize that read.
  await page.goto("/");
  await page.getByRole("button", { name: "Wallet", exact: true }).click();
  await page.getByRole("button", { name: "Connect Pera Wallet", exact: true }).click();
  // An empty SVG/defs is not a QR code. Require actual rendered modules.
  const qr = page.locator(".pera-wallet-connect-qr-code-wrapper svg");
  await expect(qr).toBeVisible();
  await expect.poll(() => qr.locator("path,rect,circle").count(), { timeout: 10000 }).toBeGreaterThan(20);
});

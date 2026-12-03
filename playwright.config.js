import { defineConfig, devices } from "@playwright/test";

// browser.spec.js holds the detailed behaviour tests and relies on Chromium-only launch
// flags. compat.spec.js repeats the core flow in every engine and on phone and tablet
// profiles: WebKit stands in for Safari on macOS, iPhone and iPad.
const compat = (name, device) => ({ name: `compat-${name}`, testMatch: /compat\.spec\.js/, use: { ...device } });

export default defineConfig({
  testDir: "tests",
  timeout: 60000,
  use: { trace: "off" },
  projects: [
    { name: "chromium", testMatch: /browser\.spec\.js/, use: { browserName: "chromium" } },
    compat("desktop-chrome", devices["Desktop Chrome"]),
    compat("desktop-firefox", devices["Desktop Firefox"]),
    compat("desktop-safari", devices["Desktop Safari"]),
    compat("iphone-13", devices["iPhone 13"]),
    compat("iphone-se", devices["iPhone SE"]),
    compat("ipad", devices["iPad (gen 7)"]),
    compat("pixel-7", devices["Pixel 7"]),
    compat("galaxy-s8", devices["Galaxy S8"]),
  ],
});

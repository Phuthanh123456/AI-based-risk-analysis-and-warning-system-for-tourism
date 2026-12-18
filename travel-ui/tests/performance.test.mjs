import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import manifest from "../src/tourism/imageManifest.json" with { type: "json" };
import { responsiveImage } from "../src/tourism/responsiveImage.js";
import { shouldAutoloadScene, scheduleScene } from "../src/screens/scenePolicy.js";

test("mobile, constrained devices and reduced-motion visitors do not initialize 3D automatically", () => {
  assert.equal(shouldAutoloadScene({ width: 390 }), false);
  assert.equal(shouldAutoloadScene({ width: 1440, cores: 4 }), false);
  assert.equal(shouldAutoloadScene({ width: 1440, memory: 2 }), false);
  assert.equal(shouldAutoloadScene({ width: 1440, saveData: true }), false);
  assert.equal(shouldAutoloadScene({ width: 1440, reduced: true }), false);
  assert.equal(shouldAutoloadScene({ width: 1440, cores: 8, memory: 8 }), true);
});

test("desktop scene initialization waits for load and idle time and can be cancelled", () => {
  let loaded, idle, started = 0, cancelled;
  const browser = {
    document: { readyState: "loading" },
    addEventListener(_event, callback) { loaded = callback; },
    removeEventListener() {},
    requestIdleCallback(callback) { idle = callback; return 17; },
    cancelIdleCallback(id) { cancelled = id; },
  };
  const stop = scheduleScene(() => started++, browser);
  assert.equal(idle, undefined);
  loaded();
  assert.equal(started, 0);
  idle();
  assert.equal(started, 1);
  stop();
  assert.equal(cancelled, 17);
});

test("every responsive image candidate exists and small landing images save bytes", () => {
  for (const [source, image] of Object.entries(manifest)) {
    assert.ok(existsSync(fileURLToPath(new URL("../public" + source, import.meta.url))));
    assert.ok(image.width > 0 && image.height > 0);
    for (const candidate of image.srcSet.split(", ")) {
      const [src, width] = candidate.split(" ");
      assert.match(src, /\.[a-f0-9]{12}\.webp$/);
      assert.ok(Number.parseInt(width) <= image.width);
      assert.ok(existsSync(fileURLToPath(new URL("../public" + src, import.meta.url))));
    }
  }
  const source = "/images/landing/halong.webp";
  const candidate = manifest[source].srcSet.split(", ").find(item => item.endsWith(" 480w")).split(" ")[0];
  const originalBytes = statSync(fileURLToPath(new URL("../public" + source, import.meta.url))).size;
  const mobileBytes = statSync(fileURLToPath(new URL("../public" + candidate, import.meta.url))).size;
  assert.ok(mobileBytes < originalBytes / 2);
  assert.equal(responsiveImage(source, "100vw").sizes, "100vw");
  assert.deepEqual(responsiveImage("https://example.test/photo.webp"), { src: "https://example.test/photo.webp" });
});

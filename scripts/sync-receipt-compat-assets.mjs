import fs from "node:fs/promises";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");
const sourceAssetsDir = path.join(rootDir, "packages", "receipt-app", "dist", "assets");
const compatAssetsDir = path.join(rootDir, "dist", "assets");

/**
 * The inherited Receipt smoke suite still verifies the original repo-root
 * build surface under `dist/assets`. The active Receipt runtime now builds
 * assets inside `packages/receipt-app/dist/assets`, so we mirror the generated
 * browser bundle into the legacy location after each build.
 */
async function syncReceiptCompatibilityAssets() {
  await fs.mkdir(compatAssetsDir, { recursive: true });

  const assetEntries = await fs.readdir(sourceAssetsDir, { withFileTypes: true });
  await Promise.all(
    assetEntries
      .filter((entry) => entry.isFile())
      .map((entry) =>
        fs.copyFile(
          path.join(sourceAssetsDir, entry.name),
          path.join(compatAssetsDir, entry.name),
        ),
      ),
  );
}

await syncReceiptCompatibilityAssets();

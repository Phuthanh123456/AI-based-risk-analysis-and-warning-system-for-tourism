import manifest from "./imageManifest.json" with { type: "json" };

export function responsiveImage(src, sizes = "(max-width: 700px) 100vw, (max-width: 1100px) 50vw, 400px") {
  const image = manifest[src];
  return image ? { ...image, sizes } : { src };
}

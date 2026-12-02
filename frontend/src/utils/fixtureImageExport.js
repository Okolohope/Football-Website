import { toPng } from "html-to-image";

export async function downloadFixtureCardAsImage(elementRef, filename = "elevn-fixture") {
  if (!elementRef?.current) return;
  const dataUrl = await toPng(elementRef.current, {
    cacheBust: true,
    pixelRatio: 2,
    backgroundColor: "#0B1117",
  });
  const link = document.createElement("a");
  link.download = `${filename.toLowerCase().replace(/\s+/g, "-")}.png`;
  link.href = dataUrl;
  link.click();
}
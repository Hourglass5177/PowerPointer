import { createCanvas, loadImage } from "@napi-rs/canvas";

/** Divide an image without resizing or dropping pixels when a service rejects its size. */
export async function divideModelImage(data: string): Promise<string[]> {
  const image = await loadImage(data);
  const horizontal = image.width >= image.height;
  const length = horizontal ? image.width : image.height;
  if (length < 2) throw Error("模型服务无法处理最小图像，原图已保留，请更换支持图像的模型");
  const middle = Math.ceil(length / 2);
  return [0, middle].map((start, index) => {
    const width = horizontal ? (index ? length - middle : middle) : image.width;
    const height = horizontal ? image.height : (index ? length - middle : middle);
    const canvas = createCanvas(width, height);
    canvas.getContext("2d").drawImage(image, horizontal ? start : 0, horizontal ? 0 : start, width, height, 0, 0, width, height);
    return `data:image/png;base64,${canvas.toBuffer("image/png").toString("base64")}`;
  });
}

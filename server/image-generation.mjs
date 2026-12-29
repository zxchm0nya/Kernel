const IMAGE_MAX_BYTES = 25 * 1024 * 1024;
const IMAGE_SIZES = new Set(["auto", "1024x1024", "1536x1024", "1024x1536"]);
const IMAGE_QUALITIES = new Set(["auto", "low", "medium", "high"]);

function timeoutSignal(ms, external) {
  const timeout = AbortSignal.timeout(ms);
  if (!external) return timeout;
  return typeof AbortSignal.any === "function" ? AbortSignal.any([external, timeout]) : timeout;
}

export async function generateImage({ model, prompt, size = "auto", quality = "auto", background = "auto", signal, fetchImpl = fetch }) {
  if (!model?.imageGenerationModel) throw new Error("Для этой модели не указана модель генерации изображений");
  if (!["openai", "lmstudio"].includes(model.provider)) throw new Error("Генерация доступна для OpenAI-compatible моделей с Image API");
  const base = String(model.baseUrl || "").replace(/\/+$/, "");
  let endpoint;
  try {
    endpoint = new URL(`${base}/images/generations`);
  } catch {
    throw new Error("У модели указан некорректный адрес Image API");
  }
  if (!["http:", "https:"].includes(endpoint.protocol)) throw new Error("Image API поддерживает только HTTP(S)");
  const cleanPrompt = String(prompt || "").trim();
  if (!cleanPrompt) throw new Error("Опишите изображение для генерации");
  if (cleanPrompt.length > 32_000) throw new Error("Описание изображения превышает 32000 символов");
  const selectedSize = IMAGE_SIZES.has(size) ? size : "auto";
  const selectedQuality = IMAGE_QUALITIES.has(quality) ? quality : "auto";
  const selectedBackground = ["auto", "opaque", "transparent"].includes(background) ? background : "auto";
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (model.apiKey) headers.Authorization = `Bearer ${model.apiKey}`;
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: model.imageGenerationModel,
        prompt: cleanPrompt,
        n: 1,
        size: selectedSize,
        quality: selectedQuality,
        background: selectedBackground,
        output_format: "png",
      }),
      signal: timeoutSignal(180_000, signal),
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new Error(`Не удалось подключиться к Image API: ${error?.message || error}`);
  }
  const responseText = await response.text();
  let data = null;
  try { data = responseText ? JSON.parse(responseText) : null; } catch {}
  if (!response.ok) {
    const detail = data?.error?.message || data?.message || responseText || response.statusText;
    throw new Error(`Image API вернул HTTP ${response.status}: ${String(detail).slice(0, 800)}`);
  }
  const encoded = data?.data?.[0]?.b64_json;
  if (typeof encoded !== "string" || !encoded) throw new Error("Image API не вернул изображение в формате base64");
  if (encoded.length > Math.ceil(IMAGE_MAX_BYTES * 4 / 3) + 8) throw new Error("Сгенерированное изображение превышает лимит 25 МБ");
  const buffer = Buffer.from(encoded, "base64");
  if (!buffer.length || buffer.length > IMAGE_MAX_BYTES) throw new Error("Image API вернул пустой или слишком большой файл");
  return { buffer, mimeType: "image/png", prompt: cleanPrompt, revisedPrompt: data.data[0].revised_prompt || "", model: data.model || model.imageGenerationModel };
}

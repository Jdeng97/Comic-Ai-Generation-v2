// src/api/generate.js
import axios from "axios";
import dotenv from "dotenv";
import { LEONARDO } from "../config/leonardo.js";
import { PANELS } from "../data/panels.js";
import { REF_IMAGES } from "../data/references.js";
import { uploadBuffer } from "../utils/cloudinary.js";
import { uploadImage } from "./upload.js";

dotenv.config();

const API_KEY = process.env.LEONARDO_API_KEY;
const HEADERS = {
  accept: "application/json",
  "content-type": "application/json",
  authorization: `Bearer ${API_KEY}`,
};

// =======================
// Generate ONE panel image
// =======================
export async function generatePanel({
  prompt,
  panelNum,
  seed,
  width,
  height,
  contextImages,
}) {
  // Only include contextImages if we actually have some
  const safeContextImages =
    Array.isArray(contextImages) && contextImages.length > 0
      ? contextImages
      : undefined;

  const body = {
    prompt,
    modelId: LEONARDO.MODEL_ID,
    styleUUID: LEONARDO.STYLE_UUID,
    width,
    height,
    num_images: 1,
    enhancePrompt: true,
    seed,
    contrastRatio: 0.5,
    ...(safeContextImages && { contextImages: safeContextImages }),
  };

  const res = await axios.post(
    `${LEONARDO.API_URL}/generations`,
    body,
    { headers: HEADERS }
  );

  const genId = res.data.sdGenerationJob.generationId;
  console.log(`🕓 [Panel ${panelNum}] Generating → ${genId}`);

  // Wait for Leonardo to finish (you can shorten this later if you want)
  await new Promise((r) => setTimeout(r, 40000));

  const fetchRes = await axios.get(
    `${LEONARDO.API_URL}/generations/${genId}`,
    { headers: HEADERS }
  );

  const img = fetchRes.data.generations_by_pk.generated_images?.[0];
  if (!img?.url) throw new Error("No image returned for generation.");

  const imageData = await axios.get(img.url, { responseType: "arraybuffer" });
  const buffer = Buffer.from(imageData.data);

  const uploaded = await uploadBuffer(
    buffer,
    `panel_${panelNum}`,
    "comic/panels"
  );

  console.log(`☁️ Uploaded panel ${panelNum} → ${uploaded.secure_url}`);

  return { panel: panelNum, id: img.id, url: uploaded.secure_url };
}

// =======================
// Main Comic Generation
// =======================
export async function generateComic(userPrompt) {
  try {
    console.log("📤 Uploading reference images...");
    const Character1Id = await uploadImage(REF_IMAGES.Character1);
    const Character2Id = await uploadImage(REF_IMAGES.Character2);
    const bgId = await uploadImage(REF_IMAGES.background);

    // Build contextMap ONLY with valid IDs
    const contextMap = {};
    if (Character1Id) {
      contextMap.Character1 = { type: "UPLOADED", id: Character1Id };
    }
    if (Character2Id) {
      contextMap.Character2 = { type: "UPLOADED", id: Character2Id };
    }
    if (bgId) {
      contextMap.background = { type: "UPLOADED", id: bgId };
    }

    const results = [];
    const sourceMap = {};

    // 🔒 Hard cap on how many panels we generate in a single run
    const MAX_PANELS = Number(process.env.MAX_PANELS || 2); // default 2 if not set
    const totalPanels = Math.min(PANELS.length, MAX_PANELS);

    console.log(
      `🧮 Total panels to generate this run: ${totalPanels} (PANELS.length = ${PANELS.length}, MAX_PANELS = ${MAX_PANELS})`
    );

    for (let i = 0; i < totalPanels; i++) {
      const panel = PANELS[i];
      let context = [];

      // Build context list based on panel definitions
      if (panel.contextImages?.length) {
        context = panel.contextImages
          .map((key) => {
            // 1) Uploaded reference images (only if id exists)
            if (contextMap[key]?.id) {
              return {
                type: contextMap[key].type,
                id: contextMap[key].id,
              };
            }

            // 2) Previously generated panels as context (panel1, panel2, etc.)
            if (/^panel\d+$/.test(key)) {
              const num = Number(key.replace("panel", ""));
              const found = results.find((r) => r.panel === num);
              if (found?.id) {
                return { type: "GENERATED", id: found.id };
              }
            }

            // 3) Anything invalid → ignore
            return null;
          })
          .filter((c) => c && c.id); // remove null / falsy ids
      }

      // Optional continuity fallback (auto use previous panel if no explicit context)
      if (!panel.contextImages?.length && i > 0) {
        const prev = results[i - 1];
        if (prev?.id) {
          context = [{ type: "GENERATED", id: prev.id }];
        }
      }

      console.log(
        `🎨 [Panel ${i + 1}] Context:`,
        context.length
          ? context.map((c) => `${c.type}:${c.id}`).join(", ")
          : "none"
      );

      // 🎯 Build the dynamic prompt from the USER'S prompt only
      const panelPrompt = `
Panel ${i + 1} of a comic story.
Story: ${userPrompt}
Show a key visual moment from this story.
No speech bubbles or text, just the artwork.
      `.trim();

      console.log(
        `📝 [Panel ${i + 1}] Prompt sent to Leonardo:\n${panelPrompt}\n`
      );

      const generated = await generatePanel({
        prompt: panelPrompt,
        width: panel.width,
        height: panel.height,
        panelNum: i + 1,
        seed: 17000 + i * 17,
        contextImages: context,
      });

      results.push({
        panel: generated.panel,
        id: generated.id,
        panelId: `panel${i + 1}`,
        url: generated.url,
      });

      contextMap[`panel${i + 1}`] = {
        type: "GENERATED",
        id: generated.id,
      };
      sourceMap[`panel${i + 1}`] = generated.url;

      if (i < totalPanels - 1) {
        console.log("⏳ Waiting before next panel...");
        await new Promise((r) => setTimeout(r, 10000));
      }
    }

    console.log("✅ All panels uploaded to Cloudinary!");
    console.table(results.map((r) => ({ panel: r.panel, url: r.url })));

    return sourceMap;
  } catch (err) {
    console.error(
      "🚨 Comic generation failed:",
      err.response?.data || err.message
    );
    throw err;
  }
}

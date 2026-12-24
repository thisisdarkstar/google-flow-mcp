import type { TechniquePreset } from "./types.js";

export const TECHNIQUES: TechniquePreset[] = [
  {
    id: "slow-push-in",
    category: "camera",
    name: "Slow Push-In",
    description: "Smooth cinematic dolly forward toward the subject to build intimacy or tension.",
    prompt_suffix: "Slow steady dolly push-in toward the subject, smooth stabilized lens movement, subtle parallax.",
  },
  {
    id: "locked-off-static",
    category: "camera",
    name: "Locked-Off Static",
    description: "Zero camera movement on a tripod; ideal for dialogue, UGC, and product demos.",
    prompt_suffix: "Completely static locked-off tripod camera at eye level, zero camera shake or zoom.",
  },
  {
    id: "slow-orbit",
    category: "camera",
    name: "Slow Orbit",
    description: "Arcing camera move around the subject to reveal depth and environment.",
    prompt_suffix: "Smooth slow 90-degree camera orbit around the subject keeping the subject centered in frame.",
  },
  {
    id: "crane-up-reveal",
    category: "camera",
    name: "Crane Up Reveal",
    description: "Rising vertical camera move revealing a wider landscape or skyline.",
    prompt_suffix: "Smooth rising crane shot ascending upward to reveal the expansive background behind the subject.",
  },
  {
    id: "handheld-doc",
    category: "camera",
    name: "Handheld Documentary",
    description: "Subtle natural breathing movement for authentic real-world feel.",
    prompt_suffix: "Natural subtle handheld documentary camera feel, shallow depth of field, authentic framing.",
  },
  {
    id: "tracking-side",
    category: "camera",
    name: "Side Tracking Shot",
    description: "Camera moves smoothly parallel to a walking, running, or driving subject.",
    prompt_suffix: "Smooth lateral side-tracking camera moving at the exact speed of the subject, straight path.",
  },
  {
    id: "macro-product",
    category: "product",
    name: "Macro Product Hero",
    description: "Crisp close-up product showcase with controlled studio reflections.",
    prompt_suffix: "Crisp macro product photography shot, controlled studio rim lighting, clean surface reflections, fixed product orientation.",
  },
  {
    id: "flat-lay-topdown",
    category: "product",
    name: "Top-Down Flat Lay",
    description: "Overhead 90-degree flat lay composition for products, food, or desk setups.",
    prompt_suffix: "Overhead 90-degree top-down flat lay framing, clean geometric layout, soft diffused daylight.",
  },
  {
    id: "golden-hour",
    category: "lighting",
    name: "Golden Hour Backlight",
    description: "Warm low-angle sunlight with soft atmospheric haze and rim glow.",
    prompt_suffix: "Warm golden hour late-afternoon sunlight, soft backlight rim glow, gentle atmospheric haze.",
  },
  {
    id: "neon-noir",
    category: "lighting",
    name: "Neon Noir Night",
    description: "Moody night lighting with wet reflective pavement and cool/warm contrast.",
    prompt_suffix: "Moody nocturnal cinematic lighting, wet reflective surfaces, cyan and amber neon edge lights, deep shadows.",
  },
  {
    id: "soft-window-ugc",
    category: "lighting",
    name: "Soft Window Daylight",
    description: "Clean, natural indoor window light for realistic creator/UGC scenes.",
    prompt_suffix: "Natural soft window daylight from the side, realistic skin tones, clean modern indoor ambiance.",
  },
  {
    id: "match-cut-ready",
    category: "transition",
    name: "Match-Cut Centered",
    description: "Centered symmetrical framing designed to cut seamlessly to the next shot.",
    prompt_suffix: "Centered symmetrical composition with clear focal silhouette against clean negative space.",
  },
  {
    id: "anamorphic-film",
    category: "style",
    name: "Anamorphic 35mm Film",
    description: "Widescreen cinema texture with subtle grain and natural color contrast.",
    prompt_suffix: "Shot on 35mm anamorphic cinema lens, subtle organic film grain, rich natural color grading, shallow depth of field.",
  },
  {
    id: "clean-editorial",
    category: "style",
    name: "Clean Editorial",
    description: "Modern sharp high-key commercial aesthetic.",
    prompt_suffix: "Clean modern editorial commercial look, tack-sharp focus, balanced color palette, minimalist composition.",
  },
];

export function findTechnique(idOrName: string): TechniquePreset | undefined {
  const needle = idOrName.trim().toLowerCase();
  return TECHNIQUES.find((t) => t.id === needle || t.name.toLowerCase() === needle);
}

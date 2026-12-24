export const PLAYBOOK = {
  workflow: [
    "Call flow_status first. If it returns a hint or active cooldown, relay it to the user and stop.",
    "Check no_spend_mode in flow_status. If true, paid video/edit/extend tools are disabled by the user.",
    "Generate images (0 credits) first to lock character, product, and lighting before spending credits on video.",
    "Before queueing paid video generations, tell the user the expected credit total and keep max_credits appropriate.",
    "Use dry_run: true to prepare and verify prompts/quotes without clicking Generate or spending credits.",
    "Call flow_wait repeatedly until finished is true; generations run serially with human-paced 25-70 s pauses.",
    "Never blindly retry a failed job with charged: \"unknown\". Call flow_assets first to see if Flow created the item.",
    "No call blocks longer than ~45 s. If a tool returns still_working with a task_id, poll flow_wait with that task_id.",
  ],
  models: {
    "Nano Banana 3 (default image)": "0 credits. Supports 14 aspect ratios (16:9, 9:16, 4:3, 3:4, 1:1, 21:9, 3:2, 2:3, 5:4, 4:5, etc.).",
    "Nano Banana 2.1 / 2 Lite": "0 credits. Fast iteration for keyframes and storyboards.",
    "Omni 1.2 Flash": "Default Flow video model. 3-15 s clips. Approx 3 credits/s at 720p up to 10 s (6 credits/s above 10 s); ~1/3 at 360p. Always rely on Flow's live quote.",
    "Veo 3.1 - Lite": "4, 6, or 8 s clips. Typically 5-10 credits for 8 s depending on plan. Always rely on Flow's live quote.",
  },
  prompt_order: "subject & action -> shot size & camera move -> location -> visual style -> lighting -> sound/dialogue",
  prompt_rules: [
    "Write prompts in English, one continuous shot per scene, one clear camera move.",
    "Repeat full descriptions of recurring characters or products in every scene, or use reusable Flow characters via flow_character.",
    "Put spoken dialogue in quotes inside a second-by-second timeline so timing matches action.",
    "Avoid naming objects you do not want in frame (negative prompting can introduce them); describe what IS in frame instead.",
    "For 9:16 social video, set aspect_ratio: \"9:16\" explicitly on every scene.",
    "Keep products in a fixed orientation (avoid flipping end-over-end mid-shot).",
  ],
  continuity: [
    "chain_previous: true starts a scene from the last frame of the previous scene in the same flow_generate call.",
    "first_frame + last_frame animates smoothly between two still images.",
    "reference_images (up to 3) keeps characters, products, or locations consistent across shots.",
  ],
};

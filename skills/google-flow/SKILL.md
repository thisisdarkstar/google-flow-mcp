---
name: google-flow
description: Generate images (0 credits) and videos (Veo 3.1 / Omni 1.2 Flash) on Google Flow using the google-flow-mcp server. Use when the user asks to create AI images, keyframes, storyboards, or video clips via Google Flow, manage Flow assets, inspect Flow credit budgets, extract QA contact sheets, or assemble clips into a finished MP4.
---

# Google Flow MCP Skill

Use the `google-flow-mcp` tools to drive Google Flow (`flow.google.com`) through the user's signed-in Chrome profile.

## Required Workflow

1. **Always call `flow_status` first.**
   - Check `signedIn`, `inProject`, `layout` (`classic` or `agent_first`), `credits_remaining`, `no_spend_mode`, and `cooldown.active`.
   - If `hint` is present or `cooldown.active` is `true`, stop and report it to the user.
   - If `no_spend_mode` is `true`, only generate images (`type: "image"`). Do not attempt paid video generation.

2. **Images first, video second.**
   - Generate still images (`type: "image"`, 0 credits) to lock composition, characters, products, and lighting before spending credits on video.
   - Use `flow_techniques` to pick camera/lighting/product/style presets and pass their `id` as `technique` in `flow_generate`.

3. **Protect credits before every paid video call.**
   - Tell the user the expected credit total before submitting paid video generations.
   - Use `dry_run: true` first when unsure of the live quote or settings.
   - Respect `max_credits` per scene and check `flow_budget` if running a multi-shot project.

4. **Poll asynchronously with `flow_wait`.**
   - `flow_generate` returns `job_ids` immediately and executes serially with human-paced 25–70 s pauses.
   - Any slow tool that returns `still_working: true` with a `task_id` must also be polled via `flow_wait` using that `task_id` — never repeat the original call.
   - Keep calling `flow_wait` until `finished` is `true`.

5. **Handle errors safely (`charged` contract).**
   - Every error includes `charged: "no" | "yes" | "unknown"` and `next_action`.
   - Never blindly retry a job with `charged: "unknown"`. Call `flow_assets` first to check whether Flow already created the media.
   - If `ACCOUNT_COOLDOWN_ACTIVE` or `SAFETY_SIGNAL_DETECTED` occurs, stop all generation calls and notify the user.

6. **Optional post-production (0 credits, requires FFmpeg).**
   - Use `flow_contact_sheet` to generate a 4×2 visual QA grid of any generated video before presenting it.
   - Use `flow_assemble` to join multiple MP4 clips with optional audio/narration.

## Prompt Writing Rules

- Write prompts in English, one continuous shot per scene, one clear camera move.
- Order: `subject & action -> shot size & camera move -> location -> visual style -> lighting -> sound/dialogue`.
- Repeat full descriptions of recurring characters or products in every scene.
- Put spoken dialogue in quotes inside a second-by-second timeline.
- Describe what **is** in frame rather than naming unwanted objects.
- Set `aspect_ratio: "9:16"` explicitly on every scene for vertical video.
- Keep products in a fixed orientation (avoid flipping end-over-end mid-shot).

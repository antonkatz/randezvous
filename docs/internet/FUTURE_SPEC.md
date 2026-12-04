# Future Spec

Features explicitly deferred from the canonical product specification. Nothing in this file is a current requirement.

## Photo wall

Delivered photographs eventually accumulate on a persistent ranked wall, with a viewer, download, and local deletion. Deferred until the core peer-to-peer rendezvous protocol is stable.

## Voice notes

An optional voice note, recorded in the browser and attached to a photograph, eventually travels with the photo over the same peer-to-peer handoff. Deferred.

## Possession inventory

The owner of a photograph eventually sees which beings received a copy through Rendezvous, based on signed possession claims and releases, with honest confirmed / last-confirmed / deleted states. Deferred.

## Other deferred items from current discussion

- Per-message-type sharing scopes, for example sharing `GOING` only with beings I am connected to.
- Shareable links.
- Local automatic banning of peers that send invalid `PING` messages. This is separate from
  the personal being ban in the main spec; bans are not gossiped or network-wide.
- Richer circle behavior beyond pinning a rendezvous ID.

## Roadmap — on-device speech-to-text

Speculative technology notes, not current requirements.

Measured in 2026, local English speech-to-text is small enough to revisit:

- **Moonshine Tiny (streaming):** about **34 MB** of weights, a streaming encoder, and
  roughly 0.1–0.8 s to first output depending on device. Confirm the model license before
  shipping.
- **Whisper Tiny:** about 39 MB as uint8/WebAssembly or 73 MB as fp16/WebGPU.
- **Whisper Base:** about 85 MB.

Potential future uses:

- **Optional voice input for one word.** Transcribe locally, show the candidate, require
  confirmation, then run the normal dictionary lookup. It must not leak the sealed word
  when room audio is active.
- **Optional local captions** for accessibility. This would require explicit opt-in and a
  change to the current promise that room audio is never transcribed.
- **Local audio-level controls**, such as per-player mute or ducking, without any
  transcription.

Not a fit for moderation or shared game rules: on-device transcripts differ, accents and
crosstalk create false positives and misses, multi-stream inference scales with room size,
and live bleeping adds latency. A speech-to-text model can help curate a word list offline,
but the shipped list and every rule that affects scoring must stay deterministic.

## Legacy code archive

The previous implementations of these deferred features are moved to `archive/` rather than deleted. They are kept for reference and are not part of the build or test suite.

## Reference

The previous product and technical design, including earlier treatments of these features, is in `docs/internet/SPEC_v0.md`. It is reference only and is not canonical.

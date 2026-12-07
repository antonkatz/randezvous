# Objective

A peer-to-peer application for anyone to experience the internet the way it was intended to. No accounts, no servers, pure freedom.

The system is permissionless: no invitation, allowlist, approval, or account is required to participate.

## Products and scope

The base is served at `/internet/`. The game **MMMM — Massively Multiplayer Mind Meld** is
served at `/mmmm/` and builds on this base; its canonical rules and wire format are in
`docs/mmmm/SPEC.md`. The base must remain complete without the game. The game reuses this
spec's identity, WebRTC mesh, signed envelopes, relay, deduplication, clock-skew tolerance,
and seed bootstrap.

The base relay MAY carry the game's `MMMM` envelope family as opaque signed game traffic
over WebRTC. `MMMM` envelopes are not `PING`, `GOING`, or `SIGNAL`, are never displayed by
the base UI, and count toward relay totals when forwarded like any other valid signed
application envelope. They remain absent from the base traffic event log. MMMM adds no
media endpoint and does not change base presence, rendezvous, verification, or media
behavior.

---

# Requirements

Deferred features are recorded separately in `docs/internet/FUTURE_SPEC.md`.

## User Stories

### US-1 — I see the public board

As anyone arriving at RDZ, I want to see every rendezvous that has been set, so that I can find a meeting to join.

**Acceptance criteria**

- The landing page lists every unexpired rendezvous channel and every being currently online that is not banned on this browser.
- Every rendezvous is public. There is no private or unlisted option.
- Each rendezvous entry shows the rendezvous's emoji ID, its scheduled time as `HH:mm`, and its participants.
- A rendezvous announcement disappears from its channel board at its scheduled time plus 3 minutes.
- The being remains in the landing page's online list independently of that announcement.
- No account, invitation, or approval is required.

### US-2 — I can filter the board

As anyone looking at the board, I want to type words to narrow the list, so that I can find a rendezvous quickly.

**Acceptance criteria**

- Typing in the filter narrows the visible rendezvous as I type.
- Clearing the filter restores the full board.
- The filter matches both the emoji and word representations of a rendezvous identifier.

### US-3 — I can set a rendezvous without an account

As anyone, I want to set a rendezvous without creating an account, so that I can meet people immediately.

**Acceptance criteria**

- I choose a time to the minute. Seconds are normalized to `00`.
- The rendezvous receives an emoji ID.
- Setting a rendezvous does not ask for or attach an image.
- Setting a rendezvous sends a signed `GOING` message.
- The rendezvous appears on my board immediately and propagates to other peers.
- The channel screen confirms the time I announced in a dedicated "your rendezvous" line. I am not listed as another participant.
- No account, registration, or approval is involved.

### US-4 — I see every being who is online

As anyone on the board, I want to see every being currently online, so that I know who is reachable.

**Acceptance criteria**

- The online list is derived from unexpired `PING` messages.
- A being banned on this browser never appears in the online list, search, a channel, a request, or a game surface. FR-28 overrides every visibility rule in this section.
- The list includes the active mask, marked as me. It is not treated as another being.
- The connected seed appears in the list while connected, labelled `seed: <domain>`. It declares itself untrustable by design, is never verified or pinned, and offers no direct media action.
- An online being shows the current connection path beside its presence: `direct` when a direct WebRTC data channel is open, otherwise `relay` when its presence reaches this browser through connected peers. A relay may show up to three observed hops and a `+N` expansion; the being panel lists all observed paths shortest first under FR-29. The active mask has no connection-path label. A direct link may also show the selected path's coarse address family (`v4`, `v6`, or `hidden`). The labels are diagnostic only: no address, port, hostname, SDP, or ICE candidate is displayed. `hidden` covers mDNS and peer-reflexive candidates.
- There is no cap or allowlist on the number of online beings.
- Presence is best effort and limited to the connected peer graph.
- Verified beings are shown before unverified beings.
- Verified beings remain visible when they are offline, marked as offline.
- Selecting a being I have verified and who is online opens their being panel, which offers `send photo` and `open voice` directly.
- A direct action does not require a rendezvous announcement, channel screen, or scheduled time. The same actions remain available inside a rendezvous channel.
- A being I have not verified, a being who is offline, and my own entry do not offer a direct media action. Unverified beings remain visible for discovery and verification.
- An unverified being cannot open a direct or channel connection to me.
- No account is required.

### US-5 — I can find and verify a being

As anyone, I want to search beings who are online, select one, verify their identity, and save them as verified, so that I can recognize them later.

**Acceptance criteria**

- I can search the online beings by word or emoji.
- Beings banned on this browser are excluded from search and can never be verified while banned.
- Selecting a being opens an optional verification step.
- After verifying, I can save that being as verified locally.
- Verified state persists in this browser with my identity.
- Verification is optional and does not gate presence or rendezvous. A photo or voice request requires local verification in both directions.
- The verification mechanism is listed under Open Questions.

### US-6 — I can verify a participant in a rendezvous

As a rendezvous participant, I want to check whether another participant is who I expect, so that I can decide whether to trust them.

**Acceptance criteria**

- Inside a rendezvous, I can open an optional verification check for any participant.
- The result is shown as verified or not verified.
- Verification is local to my browser and persists for that being.
- Verification is never required to join or attend. A photo or voice request requires both beings to have verified each other locally.

### US-7 — I choose who receives my photograph

As a participant handing off a photograph, I want to choose exactly which beings in the rendezvous receive it, so that I stay in control of who gets a copy.

**Acceptance criteria**

- During a photo handoff, the participants are listed individually.
- By default, I must press send for each being explicitly.
- No participant receives the photo without my explicit action for that being.
- Each handoff direction completes and is acknowledged independently.
- A failure with one recipient does not block another recipient.

### US-8 — I can keep my verified beings

As anyone, I want to see the beings I have verified even when they are offline, so that my trusted people do not disappear when they disconnect.

**Acceptance criteria**

- Verified beings are stored locally with my persistent identity.
- A verified being who is offline remains visible with an offline state.
- A verified being returns to the online list when a fresh `PING` arrives.
- A banned being is hidden even when previously verified. The verification record is preserved and returns if the ban is lifted.
- No account or central contact list is involved.

### US-9 — I can save a received photo before dismissing it

As a photo recipient, I want to save the photo while it is displayed, so that I keep a copy outside the app.

**Acceptance criteria**

- A received photo can be saved through the browser's download mechanism while it is displayed.
- Dismissing the photo removes the in-app copy.
- The app provides no photo wall or persistent gallery.
- Saving uses a locally generated filename and extension. The sender's filename is never transmitted, displayed, or used.
- A saved file remains on the device, subject to the operating system and browser download rules.

### US-10 — I can offer an image to another participant

As a participant, I want to choose an image and offer it to a specific being, so that only people who agree receive it.

**Acceptance criteria**

- The send action is available only for a being I have verified.
- I can start a send from that being's panel on the landing page, or from their row during an active rendezvous; neither path requires the other. A direct send does not require a rendezvous announcement, channel screen, or scheduled time.
- During an active rendezvous, the participants are listed individually with a send action.
- Pressing send for one being lets me choose an image from my device or reuse the last image I sent.
- Each press sends one image to that being only.
- My local filename is never transmitted. The offer contains only a numeric size in megabytes.
- No image bytes are sent before that being accepts.
- I can have only one outgoing image transfer in progress at a time.
- The next send becomes available only after the current recipient accepts and the image is received, or the offer is declined, cancelled, or fails.
- If an image offer is declined, cancelled, times out, or fails, I am told what happened instead of the transfer disappearing silently.
- I can cancel my outgoing transfer while it is waiting, connecting, or transferring; the recipient is told why it stopped.
- I may send again to the same being or to a different being; each send has its own image choice and its own consent.
- Each transfer completes and is acknowledged independently.
- An accepted image is displayed blurred in the browser; the recipient removes the blur to view it in full detail.

### US-11 — I must agree before receiving an image

As a recipient, I want to accept or decline an incoming image before any bytes arrive, so that I control what enters my browser.

**Acceptance criteria**

- An incoming offer shows the sender and a numeric size in megabytes before any image bytes are sent.
- The offer carries no filename, path, MIME type, preview, or other sender-supplied metadata.
- The offer itself shows no preview. Accepting is at the user's own risk.
- Multiple incoming offers can be pending at once. All are listed.
- Offers from verified beings are listed before offers from unverified beings.
- Each offer can be accepted or declined independently.
- Accepting starts the transfer. Declining sends no image bytes.
- After accepting, I can cancel the incoming transfer while it is connecting or transferring; the sender is told why it stopped.
- After transfer, the accepted image is displayed in the live media surface for that request, whether it arrived through a channel or directly, with a heavy blur.
- An accepted direct request remains usable after I navigate between the landing page and a channel.
- I remove the blur only by an explicit **remove blur** action. The interface does not show the full-detail image before I take that action.
- After removing the blur, I can save the image while it is displayed.
- Dismissing the blurred preview or the full image removes the in-app copy.

### US-12 — I can request a live audio channel

As someone with a verified contact, I want to request a live audio channel with another being, so that we can speak during a rendezvous or directly without an arbitrary cutoff.

**Acceptance criteria**

- An initiator can request an audio channel from one other being. Audio is pairwise only.
- The request is available only for a being I have verified.
- I can start the request from that being's panel on the landing page or from their row inside a rendezvous channel. A direct request does not require a rendezvous announcement, channel screen, or scheduled time.
- An accepted direct conversation remains usable after I navigate between the landing page and a channel.
- The receiver must explicitly accept and grant microphone permission before any audio flows.
- A conversation has no time limit by default.
- A local duration setting MAY cap a conversation. The cap is not negotiated, and either participant can end the call early.
- The request shows the sender's being ID and verification status together, with the duration on a separate line. An uncapped request reads `no time limit`.
- The pair may start another conversation afterwards, with no limit on reconnections.
- When a duration cap applies, a gentle pink progress bar shows the remaining time. It has no numbers. An uncapped conversation shows no progress bar.
- Either participant can mute or end the conversation early.
- Audio is live only. It is never recorded, transcribed, or uploaded.
- If the recipient declines, no audio starts and the rest of the rendezvous continues normally.
- The recipient signals that they chose accept before their microphone permission prompt opens, so the initiator knows the request was seen.
- If the request is declined, cancelled, times out, or microphone permission fails, I am told what happened instead of the voice panel disappearing silently.
- If either device's clock is too far ahead for its signals to be accepted, the request times out with a visible message instead of staying in requesting indefinitely.
- Audio ends at the configured duration cap, when either participant ends it, or on disconnect.

### US-13 — I can keep multiple masks and activate one at a time

As a person with more than one online identity, I want my browser to hold several masks and choose which one is active, so that I can move between identities without creating accounts or exposing all of them at once.

**Acceptance criteria**

- A browser can store multiple masks. Each mask is a distinct being identity with its own P-256 keypair, public key, emoji and word being ID, verification word set, and verification records.
- Exactly one mask is active at any time.
- The active mask is the only identity that sends `PING`, signs new `GOING` and `SIGNAL` messages, appears online, and can send or receive images and audio.
- Inactive masks are offline. They do not send `PING`, receive `SIGNAL`, hold live peer connections, or appear as the sender of new messages.
- The identity surface lists every stored mask, marks the active one, and allows creating, switching, and removing a mask.
- Switching masks ends any active image transfer or audio conversation, closes the active relay identity, reconnects as the new mask, and sends a fresh `PING`.
- Verification words and verified-being state shown in the interface belong to the active mask. Verification records for inactive masks persist locally.
- Existing single-mask data is migrated into the first mask.
- Removing a mask deletes its private key and local verification state. Messages already signed by that mask remain valid and unchanged. There is no recovery.
- Clearing site data removes all masks. The next visit creates a new default mask.
- Pinned channels and local channel labels are browser-level UI preferences. They remain visible across masks and are not part of a mask's identity.
- Switching masks never rewrites, retracts, or reassigns a `GOING` announcement already signed by another mask. Existing announcements remain valid until `T + 3`.

### US-14 — I can see myself online

As an active mask, I want to see myself in the list of beings currently online, so that I can confirm which identity this browser is presenting.

**Acceptance criteria**

- The landing page's online-being list includes the active mask.
- The active mask is marked as me, so it is not mistaken for another being.
- The active mask is shown as online while it is active, including when no other peer is reachable.
- Opening my own entry opens the mask switcher.
- The active mask is not listed in any rendezvous channel's participant list, even when it has a `GOING` announcement there.
- I cannot send a photo or open voice with myself.
- After switching masks, the new active mask appears in the landing list and the previous local mask is no longer shown as online.
- Filtering hides my entry when it does not match, like any other being row.

### US-15 — I can tell every rendezvous apart at a glance

As someone scanning the landing page, I want each rendezvous emoji string to be long enough to be unique, so that I can distinguish all known rendezvous without opening them.

**Acceptance criteria**

- Each rendezvous card on the landing page shows an emoji prefix of at least 3 emoji.
- The prefix extends one emoji at a time until it differs from every other known rendezvous.
- The comparison set is every known rendezvous on the landing page, including pinned rendezvous with no live announcement and rendezvous hidden by the current filter.
- Filtering the landing page never shortens or lengthens a displayed prefix.
- The prefix never exceeds the full 11-emoji canonical rendezvous ID. An 88-bit ID has exactly 11 emoji of 8 bits each, so 11 emoji always distinguish two different IDs.
- The rendered prefix is never visually truncated with an ellipsis or clipped by the layout.
- Extending the displayed prefix does not change the canonical rendezvous ID.

### US-16 — I am told when something fails

As anyone using RDZ, I want a visible explanation whenever an action or a live session fails or is dropped, so that I am never left guessing what happened.

**Acceptance criteria**

- Every user-initiated action that fails produces a visible, plain-language message.
- Every pending offer, request, transfer, or live session that is removed because it failed, was declined, timed out, was cancelled, or was ended by the other person is accompanied by a message at the moment it disappears.
- A failure never looks like success or like a silent disappearance.
- Microphone permission denial, a missing or busy microphone, blocked audio playback, connection timeout, declined or cancelled requests, failed transfers, a full connection budget, and storage failures that prevent a user action are all reported.
- The message says what happened and, where possible, what the user can do next.
- A failed action leaves the user able to retry without reloading the page.
- Invalid, duplicate, malformed, or unauthorized inbound network traffic is ignored without a user-facing message. It is not a user action and must not produce error spam.
- A notice never blocks the page and never interrupts an ongoing live session.

### US-17 — I can rely only on verified beings for signalling

As a being with a private mesh policy, I want a clear enable/disable switch that limits direct signalling to beings I have verified, so that I can choose a more restrictive connection policy without hiding public presence.

**Acceptance criteria**

- A switch labelled **Verified beings only** is available beneath the landing network traffic feed and in the mask switcher.
- The switch has an explicit on/off state, works with a keyboard, and does not rely on colour alone.
- The preference is stored separately for each mask and survives reloads.
- The preference is off by default, preserving the permissionless mesh.
- When enabled, the browser does not initiate direct mesh links to unverified beings, rejects their mesh offers, and neither sends nor accepts `SIGNAL` envelopes involving unverified beings.
- Enabling the preference closes existing direct mesh links to unverified beings.
- Verifying a being makes that being eligible for direct signalling immediately; unverifying a being removes eligibility immediately.
- Disabling the preference restores direct mesh signalling with unverified beings.
- The seed remains available as headless bootstrap infrastructure. Public `PING` and `GOING` discovery stays open, so ordinary unverified beings remain visible and can still be verified; peers that declare themselves untrustable remain visible but are not verification targets.
- Channel and media connections continue to require mutual verification regardless of the switch.

### US-18 — I am introduced to my mask on first load

As anyone arriving for the first time, I want to see which mask this browser is using and a short explanation of what to do next, so that I understand my identity before I interact.

**Acceptance criteria**

- On the first load in a browser, a card appears between the hero and the filter input.
- The card shows the active mask's full 8-word and 11-emoji sequence under **Your mask is:**.
- The card includes a short tutorial covering local identity, out-of-band verification, and meeting in a channel or directly with a verified being.
- The card is dismissible and stays dismissed across reloads in that browser.
- The card does not cover the board, trap focus, or appear on the traffic or channel screens.
- Clearing site data restores the introduction along with the rest of the browser-local state.

### US-19 — I can nickname a verified being

As someone who has verified a being, I want to add or change a local nickname for them, so that I can recognize them at a glance without reading their full identifier.

**Acceptance criteria**

- A being I have verified offers an action to add a nickname; once named, it offers actions to change or clear the nickname.
- I can add or edit the nickname from the being's verification panel, and a verified being's row exposes the same action.
- The nickname appears beside the being's emoji and word identifier wherever that being is shown, including the landing online list, rendezvous participant rows, verification panel, incoming request toast, pending-request list, and incoming photo or voice request.
- The nickname never replaces the canonical emoji or word identifier or the full 8-word verification sequence. Those remain visible and remain the basis for verification.
- The nickname is trimmed of surrounding whitespace, must not be empty when saved, and is limited to 40 characters.
- Duplicate nicknames are allowed. Two beings with the same nickname remain distinguishable by their canonical identifier.
- The nickname belongs to the active mask and persists across reloads in that browser.
- The nickname is never signed, sent, or shared with any peer.
- Changing or clearing a nickname does not change the being's ID, verification state, or verification sequence.
- Only a verified being can be named or shown with a nickname. A nickname stored for a being who is later unverified is hidden and returns if the being is verified again.
- A nickname stored for a banned being is hidden while the ban is active and returns on unban.
- Saving an empty nickname clears it and restores the normal identifier display.
- Being search and the landing filter match nicknames in addition to the word and emoji representations.

### US-20 — I can start a photo or voice request directly with a verified being

As someone who has verified another being, I want to start a photo handoff or a live voice conversation from that being's entry, so that I do not have to set or enter a rendezvous first.

**Acceptance criteria**

- Selecting a being I have verified and who is online opens their being panel. The panel offers `send photo` and `open voice` for that being.
- The same two actions remain available for verified online beings inside a rendezvous channel. The direct path is an addition, not a replacement.
- A direct request does not require a `GOING` announcement, an existing rendezvous, an active channel screen, or a scheduled time.
- I can start a direct request only with a being I have locally verified. The request is delivered only when that being has also verified me locally; otherwise it is ignored as an unverified `SIGNAL` and never becomes pending.
- Direct actions are not offered for an offline being, a being I have not verified, my own entry, or a being banned on this browser.
- A direct photo request follows the same image consent, size limit, one-outgoing-transfer rule, cancellation, timeout, and failure rules as a channel photo request.
- A direct voice request follows the same microphone consent, duration (uncapped by default), mute/end controls, cancellation, timeout, and failure rules as a channel voice request.
- The receiver can accept or decline a direct request from any screen without opening a rendezvous channel.
- An accepted direct photo or voice session remains usable while I move between the landing page and a channel.
- A direct request creates no rendezvous, channel card, participant entry, or `GOING` announcement.

### US-21 — I am notified when a verified contact tries to connect

As a receiver, I want a toast at the top of the viewport whenever a verified contact requests a photo or voice connection, so that I notice the request wherever I am in the app.

**Acceptance criteria**

- A new incoming photo offer or voice request from a being the active mask has verified shows a request toast at the top of the viewport.
- The toast appears on the landing page, inside any rendezvous channel, on the network traffic page, and above a displayed photograph.
- The toast identifies the sender by their local nickname when one is set, together with the canonical emoji and short word identifier, the request type, and its origin.
- The toast never replaces the canonical identifier or the full 8-word verification sequence. Those remain available in the request list and verification panel.
- The toast does not steal keyboard focus, does not trap input, and does not require dismissal before the page can be used.
- The toast is announced to assistive technology with a status role and stays visible long enough to read, at least four seconds.
- Several requests arriving close together may share one toast, provided it states how many requests are pending and identifies the newest sender.
- If the document is hidden when the request arrives, the request toast appears when the document becomes visible. The existing incoming-request cue still plays at arrival.
- The request toast does not accept, decline, or otherwise answer the request. The request remains pending until I act on it.
- No toast is shown for a request I initiated, for my own entry, for a banned being, or for an inbound `SIGNAL` from an unverified being that is ignored.
- A request toast is visually distinct from a failure notice. Failure notices remain at the bottom of the viewport.

### US-22 — I can see and open my pending connection requests

As a receiver, I want a small count at the top of the page showing how many incoming requests are still waiting for my answer, and a list that shows where each request came from, so that I can answer them without hunting through channels.

**Acceptance criteria**

- A small count at the top of the page shows the number of incoming photo and voice requests that are pending an answer. It includes both direct requests and requests received in a rendezvous channel.
- A pending request is an unanswered request, not a request from a being whose identity is unverified. Requests from unverified beings are ignored and are never counted or listed.
- Banning a being removes its pending requests and notifications immediately. A banned being is never counted or listed.
- The count is visible on the landing page, inside a rendezvous channel, and on the network traffic page, and it is hidden when no requests are pending.
- The count has an accessible name that includes the number, and its meaning does not rely on colour alone.
- Selecting the count opens a pending-request list. Selecting it again, or closing the list, returns to the previous screen.
- Each list entry shows the sender's local nickname when one is set, the canonical emoji and short word identifier, the request type and its size or voice duration, and when it arrived.
- Each entry shows where the request came from. A direct request is labelled `direct`. A channel request shows the channel's emoji and word identifier and, when that channel is pinned, its local gathering-circle label.
- An entry remains answerable from the list without opening its source channel. The list offers accept and decline for each request under the same consent and cancellation rules as the channel surface.
- Answering, declining, cancelling, expiring, or failing a request removes it from the list and decrements the count immediately.
- A request appears at most once in the list even when its source channel is also open.
- If a source channel expires or is unpinned while its request is pending, the request remains listed and its origin falls back to the channel's canonical identifier.
- Pending requests, the count, and the list are session-only interface state. They are never persisted, uploaded, or shared with another being.
- A nickname shown in the toast or list remains local display metadata. It is never sent as part of the request or its response.

### US-23 — I can see how much traffic this peer and the seed relay

As anyone watching the network, I want a durable count of the distinct messages this browser has relayed, broken down by day, plus the seed peer's equivalent count, so that I can understand how much traffic the network is carrying without seeing message contents.

**Acceptance criteria**

- The landing page's network traffic feed shows this browser's all-time total of distinct relayed messages, right-aligned in the feed header. It is visible at zero.
- The network traffic page's hero shows a relay breakdown for this browser and for the connected seed peer.
- Each breakdown shows an all-time total, today's count, and a row for every retained day with at least one relayed message, newest first.
- A message counts once per relaying peer when that peer first forwards it to at least one other peer. The same message relayed to many peers, replayed to a newly connected peer, or received again does not count again.
- Only valid `PING`, `GOING`, `SIGNAL`, and `MMMM` envelopes count. A peer's own envelopes, inbound messages it does not forward, invalid or expired messages, and bootstrap or mesh-control traffic never count. `MMMM` envelopes count toward the totals but are not listed in the base traffic event log.
- Counts are aggregated by the relaying peer's local calendar day on which the message was first forwarded.
- This browser's counters belong to the browser profile, persist across reloads and mask switches, and reset only when site data is cleared. They are never uploaded or shared with any being or the seed.
- The seed has the same counting behaviour. Its counters live only in its process memory, cover the current process lifetime, and reset when the seed restarts; the interface labels the seed total accordingly.
- The seed reports its counters to connected peers as display-only control metadata over the WebRTC data channel. It never sends them as `PING`, `GOING`, or `SIGNAL`, over WebSocket or HTTP, or inside bootstrap traffic.
- Clearing the session traffic log does not reset any all-time or daily relay count.
- The breakdown retains no message content, identity, peer, or payload data. Only aggregate counts and the opaque, expiring deduplication state needed to avoid counting the same message twice may be stored.
- The seed section explains, in plain language, what a seed peer is: an always-on headless relay that helps browsers find each other, has an ephemeral being identity that changes when it restarts, declares itself untrustable, never joins a game or handles photographs or voice, and forgets its counts when it restarts. When no seed is connected, the section says so instead of showing zero or stale figures as current.

### US-24 — I can see my public network addresses

As anyone troubleshooting my connection, I want to see the public IPv4 and IPv6 addresses my network presents, so that I can tell whether my internet path is dual-stack.

**Acceptance criteria**

- Selecting the live status opens a connection panel that reports the current WebRTC mesh status.
- The panel offers an explicit **check addresses** action. It contacts the address service only after that action is used.
- The result shows the public IPv4 and IPv6 address seen from outside the network, or says that a family is not available.
- A failed or partial check is explained in plain language and can be retried.
- The addresses are held in memory for this session only. They are never stored, logged, uploaded, or shared with another being or the seed.
- No peer address, local interface address, port, hostname, SDP body, or ICE candidate is displayed. The being row may show only the coarse `v4`/`v6`/`hidden` family from FR-9. The network traffic view remains free of IP addresses.

### US-25 — I can ban a being

As anyone using the mesh, I want to ban any other being locally, so that I can refuse all interaction with them without needing a host, a report, or network-wide authority.

**Acceptance criteria**

- I can ban a being from a surface that shows their canonical identity, whether they are online, offline, or known from a stored game record.
- A ban is local to this browser profile and origin. It is shared by every mask on this browser, survives reloads, and is removed only by unbanning or clearing site data.
- Banning hides the being from the online list, board, channels, search, requests, and live game surfaces. Their traffic is dropped and is never relayed by this browser. Historical records are not rewritten.
- A ban is not a report, does not notify the banned being, and is never sent to the seed or any peer. It gives me no authority over anyone else's view, and it does not hide me from the banned being.
- A ban takes effect immediately. Pending requests and notifications are removed, and active media or game sessions with that being are closed with a visible notice.
- I can see and manage banned beings in a local safety list and unban one at any time. Unbanning restores the being's previous verification and nickname state.
- I cannot ban myself or one of this browser's other masks. The connected seed is exempt by connection role.
- A ban is not a network identity ban. A being who presents a new mask has a new being ID and is not covered by the old ban.

### US-26 — I can see the observed relay path for another being

As anyone looking at an online being, I want to see whether they are directly connected or arrived through relay peers, so that I can understand latency, NAT reachability, and how much infrastructure or other browsers traffic from that being passes through.

**Acceptance criteria**

- A being row shows `direct` when this browser has an open direct WebRTC data channel to that being. A direct row may also show the selected path's coarse address family (`v4`, `v6`, or `hidden`).
- An online being without a direct link shows `relay`. When an inbound path has been observed, the row shows the first three relay peers and a `+N` count for the rest. The full path list is available from the being's panel.
- The seed is shown as one ordinary relay hop, not a special route class.
- Multiple observed paths are shown shortest first. A path is a best-effort observation from messages received from that being, never a routing guarantee, proof of the outbound path, or a trust signal.
- The path list contains only being identifiers and labels. It never contains an address, port, hostname, SDP body, or ICE candidate.
- Receipt collection is session-only, bounded, and display-only. It never changes presence, routing, relay counters, verification, media, or game state.
- When no path has been observed, the row remains honestly `relay` rather than inventing a route.
- Receipts reveal relay identities to downstream peers. That topology exposure is accepted as the cost of the diagnostic.

## Functional Requirements

### FR-0 — WebRTC-exclusive application messages and peer-assisted signalling

This is the primary transport invariant, ahead of every other functional requirement.

- `PING`, `GOING`, and `SIGNAL` are application messages. They MUST travel only over WebRTC data channels between peers.
- No `PING`, `GOING`, or `SIGNAL` may be sent, received, cached, replayed, or forwarded over WebSocket, HTTP, or any other non-WebRTC transport.
- WebSocket or HTTPS may be used only for bootstrap discovery and the SDP/ICE exchange required to establish the first WebRTC data channel. Bootstrap messages are not `PING`, `GOING`, or `SIGNAL`, and must not carry application content.
- The seed peer is a real headless WebRTC peer with an ephemeral being identity. It may receive, cache, replay, and forward `PING`, `GOING`, `SIGNAL`, and `MMMM` only over WebRTC data channels.
- Relayed `PING`, `GOING`, and `MMMM` envelopes carry signed hop receipts. `SIGNAL` is never receipted.
- The seed cannot be an image or audio endpoint. It never accepts, stores, or relays photographs or voice memos.
- `MMMM` game envelopes, when present, follow the same WebRTC-only transport and are relayed as opaque signed game traffic. They are never base application messages.
- Peer-assisted signalling is a key design principle. Connected peers forward `SIGNAL` envelopes for other peers over WebRTC data channels. A new peer uses an existing peer as its introducer wherever possible.
- Flood-once relay, deduplication, replay to new peers, and expiry all happen over the WebRTC mesh.
- If no WebRTC data channel exists, a client must not fall back to a non-WebRTC transport for application messages. It reports the peer as unreachable.
- The 100 live peer connection cap applies to the WebRTC mesh. It does not limit how many beings the browser knows about.
- The seed may be disconnected after the first mesh connection. Existing peers continue without it.

### FR-1 — The seed peer is optional

The 24/7 RDZ peer is optional. No core function may depend on it. Presence, rendezvous discovery, message relay and replay, verification, and photo or voice handoff must all continue with zero configured seed peers, provided a browser has at least one known peer. The seed may be removed, offline, or absent from configuration without stopping the rest of the network.

### FR-2 — The seed peer is a headless WebRTC peer

- The default seed peer is `randezvous.instanthero.ca`. A brand-new browser with no cached peers connects there first.
- The seed address is deployment configuration, not a protocol constant. A client may have no seed (FR-1) or a different one.
- The 24/7 peer is a long-running, in-memory-only WebRTC peer. It creates a fresh P-256 keypair at process start and keeps it only in memory.
- It has its own being ID, derived from that keypair, and is a regular peer for presence, relay, cache, replay, and signalling. The being ID is stable for the process lifetime and changes when the seed restarts or is replaced.
- The stable seed identity is its configured origin/domain. Clients identify the connected seed by its bootstrap origin and label it in the online being list as `seed: <domain>`. TLS authenticates the deployment; the ephemeral keypair authenticates the current process.
- While connected, the seed announces its current identity with a signed `PING` carrying `untrustable: true`.
- The seed is untrusted relay/bootstrap infrastructure. It declares itself untrustable by design. Clients MUST NOT offer verification or pinning for it, and MUST clear any existing verification or pin for its being ID when they observe the declaration. Its envelopes are still signature-verified like any peer's.
- It may author its own signed envelopes like any peer, including `PING`. Deployment policy forbids it from joining an MMMM game, sealing, revealing, scoring, or witnessing a record, and from acting as an image or audio endpoint.
- Over WebRTC, it may receive, cache, replay, and forward `PING`, `GOING`, `SIGNAL`, and `MMMM`. It appends its signed hop receipt to relayed `PING`, `GOING`, and `MMMM`, including replays.
- It may replay every valid, unexpired `PING` and `GOING` it holds to a newly connected peer.
- It may act as an introducer and relay `SIGNAL` envelopes between peers over WebRTC.
- Bootstrap discovery and the first SDP/ICE exchange may use WebSocket or HTTPS. All application messages use WebRTC.
- It has no durable state. A restart loses its in-memory message set and its being identity.
- It may be disconnected after the first mesh connection. Existing peers continue without it.

### FR-3 — Transport

- Application traffic (`PING`, `GOING`, `SIGNAL`) uses WebRTC data channels exclusively.
- Bootstrap discovery and the first SDP/ICE exchange may use the seed over WebSocket or HTTPS. Bootstrap is not application traffic.
- Connected peers relay `SIGNAL` envelopes and peer introductions for other peers over WebRTC data channels.
- STUN uses Google's free STUN servers by default, or a self-hosted STUN endpoint.
- TURN is optional. There is no universal reachability guarantee.
- There is no non-WebRTC fallback for application messages. If a WebRTC path cannot be established, the peer is reported unreachable.

### FR-4 — Messages are signed

- The user-visible application message types are exactly `PING` and `GOING`.
- `SIGNAL` is a peer connection-mechanics message, defined in FR-18. It is not user-visible.
- Every peer message is cryptographically signed by its creator.
- Every signed envelope carries the creator's public key. The being ID is derived from that key, so a receiver can verify the author without a separate key-discovery service.
- A message may carry a `created-at` up to one minute later than the receiver's current time, to tolerate ordinary network and device clock-skew effects. Messages dated farther in the future are invalid.
- A rejected message must never leave a user action hanging. If clock skew prevents a request or session message from being accepted, the affected request or session times out with a visible message.
- Relays preserve the original signature and never re-sign a message.
- A message with an invalid signature is rejected.
- Every being, rendezvous, and channel identifier in an envelope MUST be the canonical 15-character base64url encoding of an 88-bit value. Malformed identifiers are rejected before they can reach verification, caching, or rendering.
- Canonicalisation MUST include every own enumerable field, including a key named `__proto__`; no field may be silently omitted from the signed form.

### FR-5 — PING

```text
PING [being id] [created-at] [signature]
```

- A being's system sends a `PING` every 3 minutes by default.
- Delivery is best effort. A page that becomes visible sends a fresh `PING` promptly.
- Receiving a valid `PING` marks that being online for 5 minutes.
- Presence expires locally after 5 minutes without a fresh `PING`.
- `PING` uses flood-once relay.
- A `PING` payload MAY include `untrustable: true`. When present it MUST be exactly `true`; a false value is omitted. The declaration is signed like every other field and means the peer is not a social being. A client MUST NOT offer verification or pinning for that being, and MUST clear any existing verification or pin for it when the declaration is observed. The flag does not change signature verification, presence, relay, or discovery. A missing flag means the peer is an ordinary verifiable being.
- A `PING` whose `created-at` is more than one minute later than the receiver's current time is invalid.
- A local, non-gossiped automatic ban for invalid `PING` creators is recorded in
  `docs/internet/FUTURE_SPEC.md`. It is separate from the personal being ban in FR-28.

### FR-6 — GOING

```text
GOING [rendezvous id] [scheduled time] [created-at] [signature]
```

- `GOING` announces a rendezvous time and the sender's attendance.
- The scheduled time is coordination only. It does not gate sending images, opening audio, or connecting.
- A being may appear multiple times on a rendezvous screen if they announced more than one time.
- Setting a rendezvous always sends a `GOING` message.
- Anyone may send `GOING` for any rendezvous ID.
- Sending `GOING` as a guest is a courtesy announcement: it puts the guest on the board and lets others initiate a connection.
- A guest who does not send `GOING` may still initiate a direct WebRTC connection to a participant learned from that participant's `GOING`. The guest is not listed as a participant on the board.
- Either side that knows the other can initiate the WebRTC offer through relayed signalling. Mutual prior knowledge is not required.
- Two beings may send `GOING` for the same ID with different scheduled times.
- `GOING` uses flood-once relay.
- A `GOING` is valid until its scheduled time plus 3 minutes.
- The scheduled time MUST be no more than one week after the envelope's signed `created-at`. A farther-future announcement is invalid and is never cached or replayed.
- Clients display all valid claims for a rendezvous ID. They do not elect a canonical time.

### FR-7 — Relay, replay, and deduplication

- Each peer caches every valid, unexpired `PING` and `GOING` message it has seen.
- Each unique message is forwarded at most once by each peer to its known peers over WebRTC data channels, excluding the sender.
- Deduplication is keyed by a hash of the canonical signed bytes.
- On a new authenticated WebRTC peer connection, a peer replays all valid messages it holds, then continues live relay.
- Both sides replay to each other. Duplicates are absorbed by deduplication.
- Expired messages are purged and never replayed.
- The seed peer may also cache and replay `PING` and `GOING`, but only over WebRTC data channels. It never replays them over WebSocket or HTTP.
- Photographs and voice memos are never cached or replayed by the relay layer.

### FR-8 — Announcement expiry and channel lifetime

- A `GOING` announcement is removed from its rendezvous channel board at its scheduled time plus 3 minutes.
- Expiry is computed locally from the signed scheduled time.
- Late-arriving `GOING` messages for an expired announcement are ignored.
- The being remains on the landing page's global online list and in any other channel.
- No server decision or global deletion message is required.
- The scheduled time is coordination only. It does not gate images, audio, or connections.
- The rendezvous screen closes only when the user explicitly leaves it. There is no automatic timer close.
- The protocol cannot force a peer to stop using WebRTC. A peer may continue a session outside the good-faith policy.

### FR-9 — Peer connections

- A browser maintains at most 100 simultaneous WebRTC peer connections.
- The cap applies only to live connections. It does not limit how many beings the browser knows about.
- The seed, when connected over WebRTC, counts as one live peer connection.
- Verified peers are prioritized for retention but still count toward the 100 live connections.
- Every 5 minutes, 20% of the non-priority connections are replaced with random new peers when more peers are available.
- Random candidates are drawn from the browser's internal peer registry, which is built from peers it learns about from other peers.
- Refresh timers are jittered.
- A connection is not dropped during an active photo or voice session; refresh waits until it finishes.
- If fewer than 100 peers are available, the browser connects to all of them and does not rotate until more appear.
- The UI may show a direct peer's selected address family (`v4`, `v6`, or `hidden`) from local WebRTC stats. It must never show addresses, ports, hostnames, SDP, or ICE candidates. `hidden` covers mDNS and peer-reflexive candidates. The value is session-only and best effort.

### FR-10 — Identity

- Each mask creates a persistent P-256 keypair.
- The private key is stored in IndexedDB as a non-extractable `CryptoKey`.
- The public key, emoji being ID, verification state, and pinned keys are stored with that mask in IndexedDB.
- Masks are scoped to the browser profile and origin.
- Clearing site data removes all masks. The next use creates a new default mask.
- The being ID is derived from the public key.

### FR-11 — Emoji and word identifiers

- A canonical identifier is 88 bits.
- A being ID is the first 88 bits of `SHA-256(public key)`.
- A rendezvous ID is 88 bits from a cryptographically secure random generator.
- The word representation is 8 words from a fixed 2048-word list, 11 bits per word.
- The emoji representation is 11 emoji from a fixed 256-emoji set, 8 bits per emoji.
- Both representations encode the same 88-bit value.
- A being's full word sequence is their verification set.
- A rendezvous's full word sequence identifies it.
- The board filter and being search match either representation.
- An identifier is displayed at the shortest length that is unambiguous in the current view.
- On the landing page, a rendezvous emoji prefix uses a minimum of 3 emoji and is extended against every known rendezvous, including pinned-only and filtered-out rendezvous. It never exceeds the 11-emoji canonical ID.
- Being rows use a minimum of 6 emoji and may wrap; they are never reduced to a single truncated emoji. The full 11-emoji sequence remains the canonical ID.
- On collision, the displayed emoji or word string is extended until the entries differ.
- Extending the display does not change the underlying identity.
- The full sequence is used for verification, never the shortened display.
- A canonical rendezvous collision is resolved by generating a new identifier. A canonical being collision is computationally negligible.

### FR-12 — Time representation

- Every scheduled time is stored as an absolute UTC instant.
- The interface displays it in the viewer's local timezone as `HH:mm`.
- Seconds are never displayed.
- A day marker is shown only when the rendezvous is not today in the viewer's local timezone.

### FR-13 — Verification

- Verification is optional and local.
- Every being has an 8-word verification sequence derived from their identity.
- Verification compares that being's full 8-word sequence out of band.
- There is no pairwise comparison code.
- A verified being is marked locally and the mark persists with the browser identity.
- A peer that declares `untrustable: true` in its signed `PING` is not a verification target. The interface MUST NOT offer verification or pinning for it, and MUST clear any existing verification or pin for that being. It remains visible for presence, discovery, relay, and any surface that does not require verification. The seed is such a peer.
- Verification does not gate presence or attendance. A photo or voice request requires local verification in both directions; an unverified being's request is ignored.
- A banned being cannot be verified or nicknamed. A ban overrides an existing verification without deleting it, and unbanning restores the previous state.

### FR-14 — No universal reachability

The specification does not promise that every peer can reach every other peer. NAT traversal, churn, relay availability, and local policy may prevent a connection. A local ban is one such policy. The interface must report failures honestly rather than claim delivery.

### FR-15 — Photo persistence

- A received image is available for saving through the browser's download mechanism while it is displayed after the receiver removes the blur.
- The save action is not offered while the image is still blurred.
- Dismissing the blurred preview or the full image removes the in-app copy.
- The app keeps no photo wall, gallery, or persistent in-app collection.
- A file already saved to the device remains outside the app.

### FR-16 — Image offers and receiver consent

- Image transfer is pairwise and consensual.
- A being banned on this browser cannot participate in an image offer, transfer, or received-image surface. An existing transfer is cancelled when the ban is created.
- A sender can offer an image only to a being they have verified.
- A send can be started from a verified online being's panel without a rendezvous, or from that being's row inside a rendezvous channel.
- Each send action targets one recipient and one image.
- Pressing send for a being opens image selection or reuses the last image sent.
- A direct image request creates no rendezvous, channel card, participant entry, or `GOING` announcement.
- A sender has at most one outgoing image transfer in flight at a time.
- The next send is enabled only after the current transfer is acknowledged as received, or the offer is declined, cancelled, or fails.
- Either side can cancel a transfer before completion. The cancelling side closes its direct connection and releases the connection-budget slot; the other side receives a signed `image-decline` reason and a visible notice. A local cancellation is not reported as a local failure.
- An offer carries only a numeric size in megabytes, plus routing and consent fields.
- The sender's filename, path, MIME type, and preview are never transmitted in the offer.
- The exact byte length and safe image type are sent only after consent, inside the transfer channel.
- The receiver generates a safe local filename when saving. A sender-supplied filename is never displayed or used.
- The recipient explicitly accepts or declines.
- Either side can cancel an active transfer from its progress row. Cancellation is pairwise, signed, and releases the direct connection immediately.
- No image bytes are sent before the recipient accepts. Accepting is at the user's own risk.
- An incoming image offer plays a short notification cue so the request is noticeable without requiring the page to be in view.
- Multiple sends to the same or different recipients are independent, each with its own image choice and consent.
- Only raster image formats are accepted. SVG and other active-content image types are rejected.
- The default maximum size is 25 MiB. A transfer that exceeds the actual byte limit is aborted.
- An accepted transfer uses the authenticated WebRTC connection and is acknowledged per direction.
- Image bytes use bounded chunks and receiver-controlled backpressure so a slow mobile uplink cannot overflow the direct connection.
- A pending offer, an accepted connection, and an active transfer are all bounded. When one fails or times out, both beings are told what happened instead of seeing a permanently stuck transfer.
- An accepted image is displayed in the live media surface for that request, whether it arrived through a channel or directly.
- The received image starts behind a heavy blur. The receiver removes it only with an explicit **remove blur** action; the interface does not reveal the full-detail image before that action.
- The blur is a presentation-layer safety measure. It is not an access-control boundary: the browser has already received and decoded the image, and a modified client or developer tools can bypass the veil.
- An accepted image can be saved through the browser only after the blur is removed. Dismissing the blurred preview or the full image removes the in-app copy.
- No wall or persistent in-app gallery is created.

### FR-17 — Live audio channel

- Audio is pairwise only.
- A being banned on this browser cannot request, accept, join, or remain in an audio session. An existing session is ended when the ban is created.
- An initiator can request a live audio channel only from a being they have verified.
- A request can be started from a verified online being's panel without a rendezvous, or from that being's row inside a rendezvous channel.
- A direct voice request creates no rendezvous, channel card, participant entry, or `GOING` announcement.
- No audio flows until the receiver accepts and grants microphone permission.
- A conversation has no time limit by default.
- A local duration setting MAY cap future conversations. The cap is not negotiated with the other being, and either participant can end the call early.
- The pair may start another conversation afterwards, with no limit on reconnections.
- When a duration cap applies, a gentle pink progress bar shows the remaining time. It has no numbers. An uncapped conversation shows no progress bar.
- Either participant can mute or end the conversation early.
- A rising cue plays once when the conversation goes live, and a falling cue plays once when it ends.
- An incoming voice request plays a separate three-note notification cue.
- Audio is live only. It is never recorded, transcribed, or uploaded.
- A declined request does not consume the channel and does not affect image transfer.
- Audio ends at the configured duration cap, when either participant ends it, or on disconnect.
- Audio uses WebRTC media over the authenticated peer connection. No audio bytes pass through any relay.
- Audio requests and consent are connection mechanics, not `PING` or `GOING` messages.
- Audio control signals are `audio-request`, `audio-accepting`, `audio-accept`, `audio-decline`, `audio-end`, and `audio-mute`.
- `audio-accepting` means the recipient chose accept and is granting microphone permission. It is not consent for audio to flow.
- `audio-accept` is sent only after the recipient's microphone stream is ready.
- Waiting for an answer, for the recipient's microphone, and for the connection is bounded. Every timeout closes the pending voice session and is reported visibly.

### FR-18 — SIGNAL envelopes

- `SIGNAL` carries WebRTC offers, answers, and ICE candidates between peers.
- `SIGNAL` travels only inside WebRTC data channels. It is never sent over the seed WebSocket.
- Every `SIGNAL` envelope is addressed to a target being ID.
- Every `SIGNAL` envelope is signed by its creator.
- A client accepts a channel or media `SIGNAL` only when its creator is a being that client has verified locally.
- A verified channel or media `SIGNAL` is accepted when it names a channel the recipient is currently viewing or has an active `GOING` announcement in, or when it is a direct photo or voice request from a locally verified being.
- Follow-up offer, answer, and ICE signals are bound to the transfer identifier opened by that request. They do not need a separate channel authorization.
- A media connection completes only when both beings have verified each other locally. This applies to channel and direct requests alike.
- A channel or media `SIGNAL` from an unverified being is ignored and never appears as a pending request. Mesh signalling remains governed by FR-22.
- A `SIGNAL` authored by or addressed to a banned being is dropped before state, relay, or counters, per FR-28.
- Connected peers forward `SIGNAL` for other peers over WebRTC data channels. This is peer-assisted signalling.
- Bootstrap SDP/ICE exchanges used to create the first WebRTC data channel are separate bootstrap messages, not `SIGNAL`, and may be carried by the seed over WebSocket or HTTPS.
- The seed is a headless WebRTC peer. It may forward `SIGNAL` over WebRTC data channels like any other peer, but it never forwards `SIGNAL` over WebSocket and never accepts media.
- Peers forward `SIGNAL` flood-once, preserving the original signature.
- Relays never modify or re-sign a `SIGNAL` envelope.
- `SIGNAL` envelopes are short-lived. Stale envelopes are discarded.
- `SIGNAL` carries no image, audio, or file bytes.
- `SIGNAL` is never displayed as a being or rendezvous message.

### FR-19 — Multiple masks, one active identity

- The identity store supports multiple masks per browser.
- Each mask has its own P-256 keypair, public key, being ID, verification word sequence, verified-being records, and pinned peer keys.
- Exactly one mask is active for a browser profile and origin at any time.
- Only the active mask sends `PING`, signs new `GOING` and `SIGNAL` messages, appears online, and can hold image or audio connections.
- Inactive masks never send, receive, or hold live peer connections.
- Switching masks stops the active `PING` loop, closes the relay identity, tears down active image transfers and audio, reconnects using the new mask, and sends a fresh `PING`.
- Verification state and pinned peer keys are per mask. Pinned channels and local channel labels are browser-level preferences shared across masks.
- The ban list is browser-level and shared across masks. A ban created by any mask applies to every mask on this browser.
- A local mask cannot be banned. Removing a mask does not change bans created for other beings.
- Existing single-mask data is migrated into the first mask.
- Removing a mask deletes its private key and local verification state. Messages already signed by that mask remain valid. There is no recovery.
- `GOING` announcements already signed by a mask are not retracted or reassigned when the active mask changes. They remain valid until `T + 3`.

### FR-20 — No silent failures

- Every failure of a locally initiated action MUST be reported visibly in the interface.
- A pending request, offer, transfer, or live session that is removed because of failure, decline, cancellation, timeout, or a remote end MUST be accompanied by a user-visible message.
- Error messages MUST use plain language. Raw exception names, stack traces, and protocol codes MUST NOT be shown.
- Notices MUST be announced to assistive technology and remain visible long enough to read.
- A failed action MUST release its pending UI state so the user can retry without reloading.
- A request that receives no response MUST time out and notify instead of waiting indefinitely.
- A local user's own explicit cancel, decline, dismiss, or end action does not require an error message.
- Malformed, duplicate, expired, or unauthorized inbound messages MUST be dropped silently for safety. They are not failures of a user action.
- Blocked media playback MUST be reported and MUST be retryable through a user gesture.
- Losing a peer connection, timing out a request, or leaving a channel while media is pending MUST NOT remove a media panel without a notice.
- Closing a media session or request because of a local ban MUST produce a notice that names the ban as the cause.

### FR-21 — Network traffic observability

- The app exposes a local network traffic view for debugging the WebRTC mesh, composed of a session-only event log and the aggregate relay counters defined by FR-26.
- The view records routing metadata only: sequence, direction (`coming`, `going`, `relaying`), envelope type, author, peer, byte size, created and observed times, `SIGNAL` kind, target, destination count, replay flag, rendezvous ID, and scheduled time where applicable.
- The view MUST NOT display, store, or retain payload bodies or sensitive envelope fields. This includes image chunks, audio, SDP, ICE candidates, signatures, public keys, and any other envelope content.
- Media privacy: photographs and voice are live-only and never recorded or uploaded. A payload viewer would turn the diagnostics page into a recorder.
- Network privacy: SDP and ICE candidates can reveal local and remote IP addresses, hostnames, and NAT details. The traffic view is not a place to expose them.
- Identity hygiene: public keys and signatures are not needed to debug routing and add correlation and copy/paste risk.
- Untrusted content: rendering arbitrary payloads in the UI adds an XSS and accidental-leak surface. The view renders escaped metadata only.
- Memory bounds: the log is capped at 250 events. SDP and media bodies are far larger than metadata and would break the bounded, session-only design.
- Message-surface integrity: `SIGNAL` is connection mechanics and is never a user-visible message. `PING` and `GOING` remain the only user-visible application messages; the traffic view is diagnostics, not a second message reader.
- The traffic event log MUST remain local and in-memory. It clears on reload, never uploads, and never becomes a stored log. Aggregate relay counters use the separate persistence rules in FR-26.
- Hop receipts are transport metadata and do not appear in the traffic event log, relay counters, replay cache, or stored game records.
- Invalid, duplicate, expired, or unauthorized traffic remains silently discarded per FR-20.
- Traffic from a banned being, and traffic addressed to a banned being, is dropped before relay and never appears in the event log or relay counters.

### FR-22 — Optional verified-only mesh signalling

- Each mask stores a boolean `verifiedOnlySignalling` preference. Missing values in older mask records migrate to `false` without changing the IndexedDB schema.
- The default permissionless mesh behaviour is unchanged when the preference is off.
- When the preference is on, direct peer eligibility is `preference off OR being verified locally by the active mask`.
- The policy applies to outbound and inbound mesh offers, direct-link retention, peer rotation, queued signals, `SIGNAL` publication, relay, and reception.
- The connected seed is exempt by connection role because it is deployment infrastructure. Its ephemeral being identity and untrustable declaration do not make it a game participant or media endpoint, and the exemption never grants game participation or media access.
- `PING` and `GOING` remain permissionless and visible. The policy restricts direct signalling, not presence, discovery, attendance, or verification.
- The policy is enforced locally and is not a global allowlist, account requirement, or protocol change.
- A ban is stronger than this policy and takes precedence. A banned being is never eligible, verified or not.

### FR-23 — Local being nicknames

- A nickname is optional local display metadata attached to a being's verification record.
- Only a being verified by the active mask can be named or displayed with a nickname.
- A nickname is stored with that mask's verification records and persists across reloads.
- Adding, editing, or clearing a nickname does not change the being ID, public key, emoji, words, verification sequence, verification status, or any signed message.
- A nickname is never included in `PING`, `GOING`, `SIGNAL`, bootstrap messages, or any other network payload. It is never shared with another being or with the seed.
- Nicknames are trimmed of leading and trailing whitespace, MUST be non-empty when saved, and MUST NOT exceed 40 characters.
- An empty saved nickname clears the nickname.
- Duplicate nicknames are allowed. A nickname is not an identifier and is never used for verification.
- A nickname stored for a being who becomes unverified is hidden and is restored if that being is verified again.
- Nicknames are matched by the landing filter and being search alongside the word and emoji representations.
- Nicknames are rendered as plain text and are never interpreted as markup.
- Removing a mask removes its nicknames with the rest of that mask's verification state.
- Switching masks shows the nicknames stored for the newly active mask.

### FR-24 — Direct photo and voice requests

- A being I have locally verified and who is online offers direct `send photo` and `open voice` actions from their being panel, without a rendezvous announcement or channel screen.
- A direct request is allowed when both beings have verified each other locally, exactly as a channel request is. If the receiver has not verified the initiator, the request is ignored as an unverified `SIGNAL` and never becomes pending.
- A direct request is associated with the two beings and a transfer identifier, not with a rendezvous. It MUST NOT create or publish a `GOING`, appear as a channel or participant, or be described as a rendezvous.
- The request records whether it is direct or came from a channel so the receiver can show its origin. A request's origin does not affect its consent rules.
- Direct photo and voice requests use the same size limits, consent, cancellation, timeout, one-session limits, notification cues, and no-silent-failure rules as channel requests.
- A direct request cannot be started with myself, with an offline being, with a being I have not verified, or with a being banned on this browser.
- An accepted direct session remains available while I move between the landing page, a channel, and the traffic page. Leaving a channel or opening another channel does not end it.
- A direct session ends with the same explicit end, configured voice cap, disconnect, or failure rules as a channel session. Switching masks ends it like any other media session.
- Pending direct requests are held in memory only and expire under the same bounds as channel requests. They are not written to IndexedDB or relayed.
- A request from a banned being is dropped and never becomes pending.

### FR-25 — Incoming request notification and pending list

- An incoming photo or voice request is pending from receipt until I accept or decline it, it is cancelled, it expires, it fails, or the sender withdraws it.
- Only a request whose creator the active mask has locally verified can become pending. An unverified creator is dropped silently and is never counted, toasted, or listed.
- Every newly pending request produces a request toast at the top of the viewport on every screen. A request toast MAY aggregate requests that arrive close together, provided it identifies the newest sender and the total pending count.
- A persistent pending-request count at the top of the page shows how many requests await an answer. It is present on the landing page, in a channel, and on the traffic page, and it is hidden at zero.
- The count includes direct and channel requests. It is a count of unanswered requests, not of beings whose identity is unverified.
- Selecting the count opens a list of pending requests. The list shows each sender's local nickname when set and canonical identifier, request type, size or duration, arrival time, and origin.
- A channel origin shows the source channel's canonical emoji and word identifier and its local gathering-circle label when the channel is pinned. A direct origin is labelled `direct`. If the channel expires or is unpinned while the request is pending, the origin falls back to the canonical channel identifier.
- Each request can be accepted or declined from the list without opening its source channel. Actions follow the same consent, cancellation, timeout, and failure rules as the channel surface.
- A request appears at most once in the list, even when its source channel is also open. Answering or resolving it removes it immediately and updates the count.
- Pending requests, the count, and the list are session-only interface state. They are never persisted, uploaded, or shared with another being.
- A nickname in a request toast or list is local display metadata and is never included in the request or its response.
- A request toast does not steal focus, block interaction, or answer the request. It is announced to assistive technology and stays visible for at least four seconds. If the document is hidden on arrival, it appears when the document becomes visible.
- A request toast is distinct from the bottom failure notice defined by VS-14. A failure or timeout of a request still produces the existing visible notice.

### FR-26 — Distinct relay counters

- Every peer, including the seed peer, maintains a relay counter: an all-time total and per-day totals of the distinct signed application envelopes it has relayed to at least one other peer.
- The counted envelope types are exactly `PING`, `GOING`, `SIGNAL`, and `MMMM`. `MMMM` envelopes count when relayed but remain absent from the base traffic event log. Mesh-control, bootstrap, and media payload bytes never count.
- Message identity for counting is the same canonical signed-bytes digest used by flood-once deduplication.
- A message increments the counter only when the peer actually sends it to at least one other peer over a WebRTC data channel. A failed send, a broadcast to zero peers, and a send back to the source peer do not count.
- The first successful relay counts the message once and assigns it to the relaying peer's local calendar day. Additional destinations, replays to new peers, duplicate receipts, and later relays do not increment the total or any day.
- A peer never counts an envelope it authored.
- Invalid, expired, unauthorized, non-canonical, duplicate, and otherwise rejected envelopes never count. Envelopes authored by or addressed to a banned being are never forwarded and never count.
- A browser's counters are browser-profile-local, shared across masks, and persist across reloads. Persistent counter state contains aggregate totals and, only while a counted message can still be validly relayed, an opaque expiring deduplication digest. It contains no message bodies, authors, peers, identifiers, public keys, signatures, or timestamps beyond the day bucket.
- Clearing site data removes a browser's counters. Removing or switching a mask does not.
- The seed's counters use the same counting rules but are in-memory only and cover the current process lifetime, per FR-2. They reset when the seed restarts.
- The seed sends a counter snapshot to each authenticated data-channel client over WebRTC. A snapshot contains the seed's all-time total, its per-day totals, its process start time, and its observation time. It is display-only, unsigned control metadata, never an application envelope.
- The seed sends a snapshot after authentication and otherwise no more often than once per minute. A client may request a fresh snapshot when it opens the traffic page; requests are limited to one per minute per client. Snapshots are never carried over WebSocket, HTTP, or bootstrap messages.
- A client accepts a seed snapshot only from its connected seed peer, validates that totals are non-negative safe integers, that day keys are canonical calendar dates, and that the snapshot is bounded, and otherwise ignores it. Snapshot values never affect routing, identity, verification, or trust.
- A browser's own counters are never shared with another being or with the seed.
- Relay counters are independent of the FR-21 event log and its 250-event cap. Clearing the traffic log does not reset them.
- Counter persistence is best effort: a storage failure must not break transport or produce error spam. The in-memory count continues for that session.

### FR-27 — On-demand public address check

- Public addresses are diagnostics, not identity or routing data. They never appear in signed envelopes, presence, rendezvous, relay counters, or the FR-21 traffic view.
- The top-bar live status is a button that opens the connection panel. It reports the same online, connecting, or offline mesh state as the status label.
- The check MUST be user-initiated. Opening the panel, loading the page, connecting to the mesh, or reconnecting MUST NOT contact the address service.
- The check uses two independent HTTPS requests to a dual-stack echo service, one forced over IPv4 and one forced over IPv6, so each family is reported independently. It MUST NOT derive addresses from SDP or ICE candidates.
- Only the address reported by the echo service is shown in this panel. Local interface addresses, peer addresses, hostnames, NAT details, and candidate metadata are never shown here; the coarse family label in FR-9 is a separate being-row diagnostic and never appears in this panel.
- A family that does not complete the check is shown as **not available**. When both families fail, the panel reports the failure visibly and offers a retry.
- The result is session-only in memory. It MUST NOT be written to IndexedDB, localStorage, sessionStorage, logs, or any network payload other than the check requests themselves.
- The check is optional. Its failure MUST NOT change mesh status, presence, rendezvous, verification, or media behaviour.
- The panel states plainly that IPv4 and IPv6 addresses belong to the network and that RDZ cannot assign an address.

### FR-28 — Local being bans

- A ban is a browser-local reception policy. It refuses all interaction with one being. It is not a network-wide ban, a report, a reputation score, or a moderation authority, and it is never gossiped.
- Permissionless publication remains. A banned being may still publish and be seen by others, including this browser's masks. The ban is one-way: it changes only what this browser accepts, displays, stores, and relays.
- Every product served from this origin inherits the ban. MMMM's application of it is defined in `docs/mmmm/SPEC.md`.
- A ban record contains the being ID, the pinned public key, and the ban time. The ID and key must match. A mismatch is ignored as an identity conflict.
- Bans are stored in IndexedDB, scoped to the browser profile and origin, shared across every mask and every open tab, and bounded to 1,024 entries. At the bound, a new ban is refused with a visible explanation rather than silently evicting an existing ban.
- A new ban applies to other open tabs on the origin without a reload through a local broadcast. A tab that misses the broadcast re-reads the stored list before its next render.
- This browser's own masks cannot be banned. The active mask cannot ban itself.
- The connected seed is exempt by connection role, matching FR-22. Its rotating identity is not a stable social identity. A different seed origin is not exempt.
- Ban checks run after normal envelope verification and author-key binding, before state changes, relay, replay, counters, storage, or rendering. A matching envelope is dropped.
- A `SIGNAL` is dropped when its author or its target is banned. This prevents this browser from being used as a relay to or from the banned being.
- This browser never initiates a direct mesh connection to a banned being and refuses one from them. An existing connection is closed. Image transfers and audio sessions are cancelled, and the affected local surface reports the closure under FR-20.
- Pending requests and notifications from a banned being are removed immediately. The being is hidden from presence, rendezvous channels, search, being panels, request lists, and every live product surface. Historical game records are unchanged.
- Verification is subordinate to a ban. A banned being cannot be verified or nicknamed. A stored verification or nickname is hidden but preserved for an unban.
- Unbanning restores the being to ordinary discovery and restores the hidden verification and nickname. It does not replay traffic dropped during the ban; the being reappears on its next valid announcement.
- The ban list is local management state. It is shown only in the local safety surface and is never included in `PING`, `GOING`, `SIGNAL`, bootstrap messages, traffic data, relay counters, or any game payload.
- A ban binds to one being ID and public key. A being who presents a new mask has a new being ID and must be banned separately. There is no IP, device, network, or human-level ban.
- Banning does not delete or rewrite historical game records. It stops live interaction and prevents the being from entering new rosters or records from this browser.

### FR-29 — Signed relay receipts

- There is no separate path envelope type. A relay that forwards a `PING`, `GOING`, or `MMMM` appends a signed receipt to that existing envelope. `SIGNAL` is never receipted.
- The original author signature is preserved. The envelope ID stays stable because it excludes `receipts`; flood-once deduplication, relay counters, replay, and cache identity continue to use that ID.
- Each receipt names one relay, its public key, the hash of the previous receipt (or an empty string for the first hop), and a signature. The receipt signature covers the envelope ID, author, relay, and previous receipt hash.
- A relay verifies every existing receipt before forwarding: author signature, each receipt signature, the ID-to-key binding, and the previous-hash chain. It rejects repeated relay IDs, malformed receipts, and chains longer than eight hops.
- A relay appends at most one receipt per envelope forwarding and never appends itself twice. A receipt chain that reaches the hop limit is not forwarded further.
- Cache entries store the original envelope without receipts. A replay to a newly connected peer appends the replaying relay's receipt, and the seed follows the same rule.
- A receiving client records the observed inbound chain for that envelope's author. It keeps a bounded, session-only set of observed paths per being, sorted shortest first. The UI shows up to three hops plus a `+N` count; the being panel lists all observed paths.
- Direct links do not require receipts. A being with an open direct data channel is `direct`; a being without one remains `relay` until a receipted message from that being is observed.
- A direct message with no receipts clears stale observed paths for its author. A receipted message refreshes the observation timestamp. Observed paths expire after a short session window and never survive reload or mask switch.
- The path is inbound: it describes how messages from that being reached this browser. It is not a guarantee of the outbound path, a routing instruction, delivery proof, or a trust signal.
- Receipts are excluded from stored game records and record digests. The game strips them before adding an envelope to a record so two clients cannot disagree about a record because their messages took different paths.
- Receipts reveal relay identities to downstream peers. This topology exposure is accepted and is never used for routing, scoring, recording, verification, bans, or trust.
- A relay can withhold or strip receipts before forwarding. The displayed path is best effort and is neither proof of completeness nor proof that no other route exists.
- Old clients that reject unknown envelope fields drop receipted envelopes. Receipt-based paths may therefore be incomplete in a mixed-version mesh.

## Visual User Stories

### VS-1 — The landing page

As anyone landing on RDZ, I see the full list of beings currently online and the rendezvous channels. The hero says **The Internet is Here** in large type. Each channel shows its emoji ID and next `HH:mm` time.

### VS-2 — Rendezvous times

For a rendezvous channel, I see the beings grouped by the `HH:mm` time they announced, in ascending time order, with subtle separators between groups. My own announcement is confirmed above the groups in a dedicated "your rendezvous" line and is not counted as another participant. A being appears once for each time they announced. Each row shows whether that being is online. Online rows offer `send photo` and `open voice`. An announcement leaves this channel board at its scheduled time plus 3 minutes, while the being remains on the landing page's online list. An underlined **set rendezvous** action is always present and opens the time picker; a small **i** control beside it explains that the announcement stays on the board until three minutes after the chosen time and that more than one can be set. When I have no active announcement in this channel, an underlined **join now** action also appears at the top of the channel header, before **set rendezvous**; **join now** immediately announces the current minute without opening the picker. The empty-state message is informational and does not repeat the join action.

### VS-3 — Online beings

When I see all beings online, verified beings are shown first. Verified beings who are offline remain visible with an offline state. Every being row shows a distinguishing emoji prefix of at least 6 emoji, extended to 11 if needed, never collapsed to a single ellipsized emoji. Selecting a verified being who is online opens their panel with **send photo** and **open voice**; selecting an unverified being opens verification. Each online being also shows whether this browser has a **direct** link or reaches it through a **relay**. A relay with an observed inbound path shows the first three hops and a **+N** count; the being panel lists every observed path from them to you, shortest first. The seed appears as an ordinary hop.

### VS-4 — Emoji IDs

Being and rendezvous IDs are rendered as emoji strings. When two visible IDs collide, the strings lengthen until they are distinguishable.

### VS-5 — Circles

A circle is displayed as a pinned rendezvous ID with an optional local label. Selecting it opens that rendezvous ID. The label is local only and never shared. There is no separate circle membership or event surface. In a channel, the action reads **pin to gathering circle** and carries a small **i** control that explains a gathering circle is a channel kept in this browser's dock even without a live announcement, with a label that is never shared. On a desktop with a fine pointer, hovering the action itself reveals the same explanation.

### VS-6 — Time format

Every time in the interface is shown as `HH:mm`, never with seconds.

### VS-7 — Channel lifetime

The rendezvous screen has no automatic close. It stays open until I explicitly leave it.

### VS-8 — Photo offer

An incoming photo offer shows the sender's emoji and word being ID, with the sender's **✓ verified** status directly beside the ID when applicable. The numeric size in megabytes appears separately beneath the sender ID and never includes or appears joined to the verification status. The offer shows no filename, path, MIME type, or preview.

### VS-9 — Audio progress

When an audio conversation has a configured duration cap, a gentle pink progress bar shows the remaining time without numbers. A conversation without a cap shows no progress bar.

### VS-10 — Mask switcher

The identity chip opens a mask switcher. It lists every stored mask by its emoji and words, marks exactly one as active, and offers create, switch, and remove actions. Switching shows a brief connecting state and ends any active image or audio session. At no point are two masks shown as active. The active mask's full 8-word verification sequence wraps inside the dialog and is never truncated with an ellipsis.

### VS-11 — Landing rendezvous emoji prefixes

Every rendezvous card on the landing page shows its full distinguishing emoji prefix, never a clipped or ellipsized fragment. The prefix starts at 3 emoji and grows only when another known rendezvous shares it. The maximum is the canonical 11 emoji.

### VS-12 — Landing orbit

The landing hero carries a subtle elliptical orbit with one slow-moving dot behind the content. The motion is decorative, takes about 26 seconds per revolution, does not intercept input, and does not appear inside a rendezvous channel. Reduced-motion preferences stop the animation.

### VS-13 — Masthead and marks

The app shows a centered, low-contrast masthead reading `rendezvous ✳ by [InstantHero mark]` above the top bar. The three intersecting lines are the RDZ mark and also appear in the top-bar brand button. The masthead is a single link to `https://instanthero.ca` that opens in a new tab, leaving the current session in place. Empty space around the masthead does not intercept input.

### VS-14 — Failure notices

Failures appear as a short, plain-language notice fixed at the bottom center of the screen. The notice is announced with `role="status"`, stays visible for at least four seconds, does not block interaction, and disappears on its own. Removing a failed or declined panel is always paired with a notice that explains why it went away.

### VS-15 — Verified-only signalling switch

A compact shield-and-track switch labelled **verified only** sits directly beneath the landing network traffic feed. The mask switcher repeats it in a quiet privacy card with the heading **Verified beings only** and a short explanation. The switch has no resting outer border or shadow. Its off state uses neutral paper and ink; its on state uses darker gray ink, a filled gray track, and a moved thumb. Keyboard focus is clearly outlined, the thumb motion is subtle, and reduced-motion preferences remove the transition. The shield, track, accessible name, and state remain visible on narrow screens. A small note beneath the switch says **We encourage you to keep your public relay on to help the network stay connected and strong**, acknowledges that turning it off is valid, and offers an inline **read why?** disclosure. The disclosure explains that peer connections help other beings reach one another without carrying their private content: peers relay connection requests and public presence signals, while photographs and voice remain direct between sender and recipient. It also explains the trust-versus-reachability tradeoff without blocking the page.

### VS-16 — Desktop received-photo surface

As someone receiving a photograph on a desktop or other wide pointer screen, I want the photograph and its actions to fit my viewport together, so that I never have to scroll to see or use them.

**Acceptance criteria**

- This layout applies only when a received photograph is displayed and the viewport is wider than the existing narrow-screen breakpoint and has a fine pointer. A wide touchscreen keeps the narrow-screen behavior.
- The backdrop fills the viewport. The dialog fits inside the space below the app masthead and above a bottom safe margin, with no document scrollbar and no scrollbar inside the viewer.
- The dialog uses the available width and height for the photograph. The image scales to fit both dimensions at once, preserves its intrinsic aspect ratio, is never cropped, and never exceeds the available bounds.
- The title, size/save reminder, and current actions remain visible without scrolling at every desktop viewport size, including short windows.
- The photograph starts heavily blurred with **remove blur** and **dismiss** actions. **save to device** appears only after the blur is removed.
- While the photograph is open, document scrolling stays locked; leaving the photograph restores the previous scroll position.
- Dismissing, leaving the channel, or switching masks closes the viewer, releases its object URL and decoded image bitmap, and restores scrolling.
- Resizing the viewport or completing image decoding recomputes the fit, so the photograph and actions remain in view without user intervention.

### VS-17 — Channel navigation

As anyone inside a rendezvous channel, I want navigation to be distinct from the channel title and actions, so I always know where I am and how to return to the landing page.

**Acceptance criteria**

- The back-to-landing control sits in its own navigation row above the rendezvous title on desktop and mobile.
- The navigation row does not share a line with the channel title or channel actions.
- On mobile, the back control starts at the left edge of the channel content, has a comfortable touch target, uses clear text contrast, and shows a visible keyboard focus indicator.

### VS-18 — First-load mask card

A new browser shows a quiet paper card between the hero and the filter input. The card labels the full active mask with **Your mask [mask symbol] is:**, followed by its 11 emoji and 8 words. A **mini-tutorial** beside or beneath the identity explains that the mask lives only in this browser, that verification means comparing the eight words out loud, and that a photo or live voice can be offered, with the other being accepting before anything is shared. A small **got it** action dismisses the card. The card never overlays the board or traps focus, and it is absent from the network traffic and rendezvous channel screens.

### VS-19 — Being nicknames

A verified being with a nickname shows it as a quiet, emphasized label directly beside their emoji and word identifier. The nickname is visually distinct from the canonical identifier and never replaces it; the identifier and full 8-word verification sequence remain available in the verification panel. Adding or editing uses a small inline form with **save** and **cancel**, and saving an empty field removes the nickname. Unverified beings show no nickname. Long nicknames wrap rather than truncating the canonical identifier with an ellipsis.

### VS-20 — Direct photo and voice actions

A verified being's panel shows **send photo** and **open voice** as two quiet actions beside the canonical emoji and word identifier when that being is online. The panel still shows the full 8-word verification sequence, the local nickname when set, and the **unverify** action. An offline verified being keeps the panel and its identity details but does not offer either media action. Opening a direct request uses the existing image-size or voice-duration copy and makes clear that no rendezvous is involved; a direct request is labelled **direct** wherever its origin is shown.

### VS-21 — Incoming request toast

A new request from a verified contact appears as a small paper toast at the top of the viewport, above the current screen and any channel or traffic view. It shows the sender's nickname when set, the canonical short emoji and words, whether the request is a photo or voice, and whether it came from a channel or directly. The toast uses the same quiet paper and ink as the rest of the board, never the failure-notice treatment at the bottom. It does not cover the top-bar controls, does not take focus, and updates to a pending count when several requests arrive together.

### VS-22 — Pending request count and list

A small count sits at the top of the page, beside the live status and identity chip, and is visible on the landing page, in a channel, and on the traffic page. It reads as a compact badge with the number of pending requests and an accessible label such as **2 pending requests**. Selecting it opens a quiet list or sheet. Each row shows the sender's nickname when set above the canonical short emoji and words, the request kind and size or duration, and the origin: a pinned gathering circle's local label with its channel identifier, another channel's identifier, or **direct**. Each row keeps **accept** and **decline** together. When no requests are pending, the count is absent, not shown as zero. The list never becomes a photo gallery or a persistent inbox.

### VS-23 — Blurred received photo

A received photograph opens in the received-photo viewer under the heading **photo preview**, with the image heavily blurred and the numeric size shown beneath it. The only actions in this state are **remove blur** and **dismiss**; no save action is offered. **Remove blur** reveals the full-detail image, changes the heading to **image**, and reveals **save to device** alongside **dismiss**. The blur is a visual veil, not an access-control boundary. Dismissing in either state removes the in-app copy.

### VS-24 — Browser navigation

As anyone moving between the landing page, a rendezvous channel, and the network traffic page, I want browser back and forward to follow the same navigation, so the browser controls behave like the in-app back control.

**Acceptance criteria**

- The landing page is the history base; opening a channel or the network traffic page adds one browser history entry.
- Browser back from a channel or the traffic page returns to the landing page instead of leaving RDZ, and browser forward restores the view that was left.
- Switching directly between non-landing views does not stack extra history entries; one back step still returns to the landing page.
- The in-app back controls and browser back produce the same result.
- The network traffic page's back control sits in its own navigation row above the title and actions on desktop and mobile, matching the channel navigation row.

### VS-25 — Relay counter breakdown

As anyone looking at network traffic, I see a quiet count of relayed messages that distinguishes this browser from the seed.

**Acceptance criteria**

- On the landing page, the network traffic feed header shows the words **all time** and this browser's distinct relayed total at its far right. The total is visible at zero, remains right-aligned, and never overlaps or clips the feed title or session direction counts on narrow screens.
- On the network traffic page, the hero contains a breakdown with two labelled sections: **this peer** and **seed peer**.
- Each section shows its all-time total as the primary number, today's count, and a compact row or bar for each retained day with at least one relayed message, newest first. Numbers are always rendered as text; meaning never depends on colour alone.
- The **this peer** total is the same value shown in the landing feed header.
- The **seed peer** section states the seed's counters cover the current seed process, shows when the snapshot was observed, and explains in plain language that a seed peer is an always-on headless relay that helps browsers find each other, has an ephemeral being identity that changes when it restarts, declares itself untrustable, never joins a game or handles photographs or voice, and forgets its counts when it restarts.
- When no seed is connected, the **seed peer** section reads as unavailable and does not show zero or an old snapshot as if it were current.
- Counts update without a reload as new messages are relayed.
- The breakdown sits above the traffic filters and event list, never displays message bodies or per-message metadata, and does not change the session log's direction counts, cap, filters, rows, or clear action.

### VS-26 — Connection panel

Selecting the live status in the top bar opens a quiet connection panel. It repeats the current live, connecting, or off state in plain language, then presents **public addresses** with separate IPv4 and IPv6 rows. Before a check both rows read **not checked**; while checking they read **checking…**; afterward each shows the address or **not available**. A single **check addresses** action sits beside the heading and becomes **check again** after a successful check. The panel explains that the check runs only on request, that it uses icanhazip.com's family-specific echo, and that RDZ stores and shares nothing. A note explains that an address belongs to the network and cannot be assigned by RDZ. The panel closes with **close** and never shows peer, local, SDP, or ICE address data.

### VS-27 — Banning a being

Every being panel shows a quiet **ban being** action below verification and media actions. Selecting it opens a confirmation card with the being's nickname when set, the full emoji and word identifier, and four plain-language points: the ban stays on this browser, the being is not notified, it is one-way, and it can be undone. **ban being** confirms; **cancel** closes. After confirming, the being disappears from the board, channels, search, and requests immediately, and a bottom notice reads **Banned. This being is hidden on this browser.** A **banned beings** section in the masks and safety surface lists each banned being with its full identifier, ban date, and an **unban** action. Unbanning asks for confirmation and restores the being to ordinary discovery. The section explains that a ban is local, silent, not a report, and can be bypassed by a new mask.

---

# Open Questions

None. The spec is ready for implementation.

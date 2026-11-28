---
name: shrine-editorial-ui
description: Editorial, heritage-inspired design system for a neighborhood Ganesh shrine. Use whenever creating or styling React frontend pages, components, calendars, booking drawers, or the spiritual assistant UI.
---

# Shrine Editorial UI Design System

## Aesthetic Direction
- Editorial calm and architectural heritage (inspired by warm earth minimalism and Kinfolk print pacing).
- Reject generic SaaS aesthetics: NO neon gradients, NO default Tailwind blue buttons, NO cluttered cards, NO auto-playing media.

## Color Tokens
- Canvas / Page Background: `#FAF7F2` (Warm Sandstone)
- Elevated Surface / Cards: `#F3EDE2` (Alabaster Parchment)
- Primary Ink: `#1C1917` (Deep Basalt)
- Secondary Ink: `#57534E` (Weathered Stone)
- Primary Accent (CTAs, active states, sacred markers): `#9A3412` (Deep Kumkum / Terracotta)
- Subtle Borders & Dividers: `#D6C7B2` (Muted Brass)

## Typography & Layout
- Display & Section Headings: `'Cormorant Garamond', Georgia, serif` — generous line-height, high contrast.
- UI, Body, & Schedules: `'Plus Jakarta Sans', system-ui, sans-serif` — clean, readable, tabular numerals for times/slots.
- Generous vertical whitespace (`py-16` to `py-24` between sections) and clean 1px hairlines (`border-[#D6C7B2]`) instead of heavy drop shadows.

## Motion & Interaction Laws
- **Natural Motion:** Pulse subtly to confirm booking success; expand existing cards/drawers in place rather than abruptly replacing views; use blur icon crossfades for state swaps; apply resistance at drag boundaries; use clean masked wipes for initial section entrances.
- **Attention & Repetition:** Dim background surfaces outside the active modal/drawer (`backdrop-blur` + muted overlay) so the interface never competes for attention. Animate frequently used controls minimally so repeated actions stay unobtrusive.
- **Three Usability Laws:**
  - *Fitts's Law:* Make primary booking buttons and slot pills large (`min-h-11` / `44px+`) and positioned close to the selection context.
  - *Hick's Law:* Keep navigation to 4 top-level links and trim redundant form fields (Name + Contact + Party Size 1–6 only).
  - *Doherty Threshold (<400ms):* Use optimistic UI states, instant loading feedback, and Redis-backed caching so interactions respond well under 400ms.

## Key Domain Components
1. **Sanctum Status & 6-Pax Capacity Bar:** Visually display remaining spots out of 6 as discrete circular/pill indicators so visitors immediately grasp the intimate street-side footprint.
2. **Heritage & Founder's Word:** Long-form editorial column (`max-w-2xl`), pull-quotes in serif italic, archival photo framing, and clear street etiquette guidelines.
3. **Sacred Monthly Calendar:** Clean list/grid highlighting Sankashti Chaturthi, Vinayaka Chaturthi, and Tuesdays, clearly badging which days require a 15-minute slot reservation due to street crowd limits.
4. **Grounded Spiritual Assistant Drawer:** Slide-over panel showing verifiable source citation pills (e.g., ``) beneath every response.

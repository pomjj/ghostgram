# Ghostgram install site: how a one-tap install can actually work

The site (<https://ghostgram-install.vercel.app>) returns 409-free `manifest.plist` only when a
signed build is configured. This file records why, and how to switch the site to a real
"tap the button, iOS installs it" flow.

## The constraint

iOS shows the system "Install" dialog from `itms-services://?action=download-manifest&url=…` only
after it has verified the code signature in the `.ipa`. An unsigned (or ldid/fakesigned) build
reaches installd, fails verification, and the phone reports "Cannot connect to <host>". No web page,
`mobileconfig` profile, DNS trick or query parameter changes that. Profiles can only carry
settings, VPN/MDM payloads, web clips and UDID enrolment, not an application bundle.

So "one tap" == "the IPA is signed with a certificate the device trusts". The only question is
where that signature comes from.

## What the site already implements

| Piece | File | Behaviour |
| --- | --- | --- |
| OTA manifest | `ghostgram-site/api/manifest.js` | Builds the plist. Source order: `SIGNED_IPA_URL` → GitHub release `SIGNED_TAG`/`SIGNED_ASSET` → 409. `?probe=1` returns `{signed:boolean}` as JSON so the page never opens a dead dialog. |
| IPA streaming | `ghostgram-site/api/ipa.js` | Streams the release asset through the site (Range forwarded). Prefers the signed release when `SIGNED_TAG` is set, otherwise the unsigned CI build pinned by `IPA_TAG`. |
| Page | `ghostgram-site/index.html` | Probes `/api/manifest?probe=1` on load. If signed, it hides the signer grid and shows one **Установить на iPhone** button that fires `itms-services`. If not, it shows deep links into Feather/ESign/AltStore/SideStore. |

## Route A — free Apple ID, 7 days (what the user picked)

Nothing to configure on Vercel; the page already does it. Flow: signer app on the phone → deep
link → signer downloads `/api/ipa` → signs with the user's own free certificate → installs.
Lifetime is 7 days, then refresh in the signer (Feather/SideStore refresh themselves when the
phone is on Wi-Fi).

Limits that come from Apple, not from this code:

- A free certificate is created on the device after signing in with the Apple ID, so the signed
  `.ipa` cannot exist beforehand and cannot be hosted by the site.
- 3 sideloaded apps at once, 10 new App IDs per week.
- No push notifications and no VoIP calls on free certificates.
- The signer itself has to be installed once. Every "no computer" signer (Feather, SideStore,
  KSign) still needs a one-time bootstrap — a shared certificate from some other site, or a
  computer for the first install.

## Route B — paid certificate (1 year, push works)

Either an Apple Developer account ($99/yr) or a certificate bought from a signing service. Once a
signed `.ipa` exists, one Vercel env var flips the whole site to the one-tap flow — no redeploy of
code needed (env changes require a redeploy to take effect, but no edits):

```
SIGNED_IPA_URL = https://…/Ghostgram-signed.ipa     # simplest: signed file hosted anywhere
# or
SIGNED_TAG     = ghostgram-signed-<sha>             # release tag with SIGNED_ASSET attached
SIGNED_ASSET   = Ghostgram-signed.ipa
IPA_BUNDLE_ID  = <bundle id in the provisioning profile>
```

`.github/workflows/ghostgram-ipa.yml` already has the signed-build steps: when
`SIGNING_P12_BASE64`, `SIGNING_PROFILES_TAR_GZ_B64` and the `BUNDLE_ID` variable exist, it builds a
signed IPA and publishes a `ghostgram-signed-<sha>` release with both `Ghostgram.ipa` and
`Ghostgram-signed.ipa` attached. Set `SIGNED_TAG` to that tag and the page's single install button
appears on its own.

## Web signing services (no computer, but not "free")

Services such as ipasign.cc sign an uploaded IPA with a P12 + `.mobileprovision` in the browser and
hand back an `itms-services` link. That is a real one-tap install, but it needs a certificate the
user already owns, so it is Route B with extra steps — useful when the user has a certificate but
cannot run GitHub Actions.

## What not to do

- Do not point `itms-services` at the unsigned build: it produces a confusing "cannot connect"
  error on the phone and looks like the site is broken.
- Do not ship a `mobileconfig` "installer": it cannot install an app bundle and asking users to
  install an unknown profile is both useless and a security smell.
- Do not claim TrollStore support: it only covers iOS ≤ 17.0.

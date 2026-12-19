# Xcode Cloud notarization proof

This isolated Xcode project is an experiment. It does not replace the release workflow and does not publish anything. No Developer ID certificate or notary API key belongs in this project.

- Project: CrossRecorderArchiveProof.xcodeproj; scheme: CrossRecorderArchiveProof.
- Select only a manual build on the experiment branch. Use one macOS Archive action with the Notarize post-action and set CROSS_CLOUD_PROOF=1. Do not configure App Store submission, TestFlight, or release upload.
- The Archive retains the Electrobun app and bundle ID. On the disposable copy, it puts all Mach-O files in `Contents/MacOS`, with relative symlinks preserving the original helper and uninstaller paths. Nested code is prepared inside-out with Hardened Runtime and stable identifiers; Bun keeps JIT and microphone entitlements. The staging script intentionally contains no Developer ID key. Only Xcode Cloud's export can produce Developer ID artifacts in this experiment.
- Build 1 reached Apple's notarization service but failed with an invalid signature and missing Hardened Runtime. The revised local Archive passed strict signature verification with an ad hoc outer signature, all 10 nested Mach-O preparations, the compatibility path checks, and a Bun JavaScript smoke test. This is not evidence of Developer ID, notarization, TCC or update compatibility.
- Accept only if the notarized app retains the original bundle ID and all helpers; verify strict signatures and effective entitlements, Gatekeeper and the notarization ticket. Repackage the signed bytes into the update format and validate a localhost update before making any distribution change.

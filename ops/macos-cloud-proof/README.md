# Xcode Cloud notarization proof

This isolated Xcode project is an experiment. It does not replace the release workflow and does not publish anything. No Developer ID certificate or notary API key belongs in this project.

- Project: CrossRecorderArchiveProof.xcodeproj; scheme: CrossRecorderArchiveProof.
- Select only a manual build on the experiment branch. Use one macOS Archive action with the Notarize post-action and set CROSS_CLOUD_PROOF=1. Do not configure App Store submission, TestFlight, or release upload.
- The archive build phase consumes the original Electrobun app. It uses the existing bundle ID and copies the full payload, rather than renaming the launcher or rebuilding the helpers inside Xcode.
- Locally verified with Xcode 27.3 and XcodeGen 2.48.0: the unsigned Archive is identified as a macOS application, and the archived application matches the originally built app (diff -qr). Shell syntax and the rejection of a non-opted-in run pass. The Apple cloud build, Developer ID signing and notarization have not been exercised.
- Accept only if the notarized app retains the original bundle ID and all helpers; verify strict signatures and effective entitlements, Gatekeeper and the notarization ticket. Repackage the signed bytes into the update format and validate a localhost update before making any distribution change.

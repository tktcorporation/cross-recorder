// capture-system-audio.swift
// Each process captures a single source. System audio uses ScreenCaptureKit,
// microphone audio uses AVFoundation independently of WebKit visibility.
// Requires macOS 13.0+.
//
// Usage: capture-system-audio [--sample-rate 48000] [--channels 2]
//        capture-system-audio --mic --channels 1 [--device-id ID | --device-label NAME]
//        capture-system-audio --mic --check --list-mics
//        capture-system-audio --mic --check --request-microphone
// Output: Raw PCM Int16LE interleaved data on stdout
// Status: JSON messages on stderr ({"status":"started"}, {"level":0.42}, {"error":"..."})
// Stop:   SIGTERM or SIGINT

import Foundation
import ScreenCaptureKit
import CoreGraphics
import CoreMedia
import AVFoundation
import CryptoKit

// MARK: - Configuration

struct Config {
    var sampleRate: Int = 48000
    var channels: Int = 2
    var checkOnly: Bool = false
    var microphone = false
    var waitBeforePrompt = false
    var deviceLabel: String?
    var deviceID: String?
}

func parseArgs() -> Config {
    var config = Config()
    let args = CommandLine.arguments
    var i = 1
    while i < args.count {
        switch args[i] {
        case "--sample-rate":
            i += 1
            if i < args.count, let rate = Int(args[i]) {
                config.sampleRate = rate
            }
        case "--channels":
            i += 1
            if i < args.count, let ch = Int(args[i]) {
                config.channels = ch
            }
        case "--check":
            config.checkOnly = true
        case "--wait-before-prompt":
            config.waitBeforePrompt = true
        case "--mic":
            config.microphone = true
        case "--device-id":
            i += 1
            guard i < args.count, !args[i].isEmpty else { fail("Missing microphone ID.") }
            config.deviceID = args[i]
        case "--device-label":
            i += 1
            guard i < args.count, !args[i].isEmpty else {
                fail("Select the microphone again before recording.")
            }
            config.deviceLabel = args[i]
        default:
            break
        }
        i += 1
    }
    return config
}

func writeStatus(_ dict: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: dict),
       let str = String(data: data, encoding: .utf8) {
        FileHandle.standardError.write(Data((str + "\n").utf8))
    }
}

func fail(_ message: String) -> Never {
    writeStatus(["error": message])
    exit(1)
}

// Do not enumerate screens or create a capture session from Settings.
// Preflight cannot distinguish first use from a refusal.
@available(macOS 13.0, *)
func printPermissionStatus() {
    let microphone: String
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: microphone = "granted"
    case .denied: microphone = "denied"
    case .restricted: microphone = "restricted"
    case .notDetermined: microphone = "prompt"
    @unknown default: microphone = "unknown"
    }
    let permissions = [
        "microphone": microphone,
        "screen": CGPreflightScreenCaptureAccess() ? "granted" : "not-granted",
    ]
    if let data = try? JSONSerialization.data(withJSONObject: permissions) {
        FileHandle.standardOutput.write(data)
    }
}

// MARK: - Microphone

// Keep hardware identifiers (e.g. Bluetooth addresses) out of preferences.
@available(macOS 13.0, *)
func microphoneID(_ device: AVCaptureDevice) -> String {
    let digest = SHA256.hash(data: Data(device.uniqueID.utf8))
    return "avf:" + digest.map { String(format: "%02x", $0) }.joined()
}

@available(macOS 13.0, *)
func listMicrophones() -> Never {
    let defaultID = AVCaptureDevice.default(for: .audio)?.uniqueID
    let devices: [[String: Any]] = AVCaptureDevice.devices(for: .audio).map { device in
        ["deviceId": microphoneID(device), "label": device.localizedName,
         "isDefault": device.uniqueID == defaultID]
    }
    guard let data = try? JSONSerialization.data(withJSONObject: devices) else {
        fail("Cannot list microphones.")
    }
    FileHandle.standardOutput.write(data)
    exit(0)
}

@available(macOS 13.0, *)
final class MicrophoneRecorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    private let session = AVCaptureSession()
    private let control = DispatchQueue(label: "microphone-control", qos: .userInitiated)
    private let samples = DispatchQueue(label: "microphone-samples", qos: .userInitiated)
    private var announced = false
    private var selectedID = ""

    func run(_ config: Config) -> Never {
        guard config.channels == 1, config.sampleRate == 48000, !config.checkOnly else {
            fail("Microphone capture requires 48 kHz mono audio.")
        }
        let signals = [SIGTERM, SIGINT].map { number -> DispatchSourceSignal in
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: control)
            source.setEventHandler {
                if self.session.isRunning { self.session.stopRunning() }
                self.samples.sync {}
                writeStatus(["status": "stopped"])
                exit(0)
            }
            source.resume()
            return source
        }
        // Only a permission dialog can take focus from the text field.
        // An authorized mic can start while the AX helper binds that field.
        let begin = { self.control.async { self.start(id: config.deviceID, label: config.deviceLabel) } }
        if AVCaptureDevice.authorizationStatus(for: .audio) == .authorized {
            begin()
        } else {
            if config.waitBeforePrompt {
                guard FileHandle.standardInput.readData(ofLength: 1) == Data([1]) else { exit(1) }
            }
            AVCaptureDevice.requestAccess(for: .audio) { allowed in
                guard allowed else {
                    fail("Microphone permission denied. Allow Cross Recorder in System Settings → Privacy & Security → Microphone.")
                }
                begin()
            }
        }
        return withExtendedLifetime(signals) { dispatchMain() }
    }

    private func start(id: String?, label: String?) {
        let device: AVCaptureDevice
        if let id = id {
            guard let selected = AVCaptureDevice.devices(for: .audio).first(where: { microphoneID($0) == id }) else {
                fail("Selected microphone unavailable. Reconnect it or choose another microphone.")
            }
            device = selected
        } else if let label = label {
            // WebKit device IDs are origin-specific. Never substitute another
            // microphone when the selected one cannot be identified uniquely.
            let matches = AVCaptureDevice.devices(for: .audio).filter { $0.localizedName == label }
            guard matches.count == 1, let selected = matches.first else {
                fail("Cannot identify the selected microphone. Choose another microphone or System default.")
            }
            device = selected
        } else if let current = AVCaptureDevice.default(for: .audio) {
            device = current
        } else {
            fail("No default microphone found.")
        }

        selectedID = microphoneID(device)
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(disconnected(_:)),
                           name: AVCaptureDevice.wasDisconnectedNotification, object: device)
        center.addObserver(self, selector: #selector(disconnected(_:)),
                           name: AVCaptureSession.runtimeErrorNotification, object: session)
        guard let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else {
            fail("Cannot open the selected microphone. Check the device and its permissions.")
        }
        session.beginConfiguration()
        session.addInput(input)

        // Ask AVFoundation to resample Bluetooth and other device-native rates
        // before the first buffer. The WAV writer accepts only mono Int16LE.
        let output = AVCaptureAudioDataOutput()
        output.audioSettings = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: 48000.0,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false
        ]
        output.setSampleBufferDelegate(self, queue: samples)
        guard session.canAddOutput(output) else { fail("Cannot configure microphone output.") }
        session.addOutput(output)
        session.commitConfiguration()
        session.startRunning()
        if !session.isRunning { fail("The microphone did not start.") }
    }

    @objc private func disconnected(_ notification: Notification) {
        fail("Microphone stopped. Reconnect it or choose another input.")
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
                       from connection: AVCaptureConnection) {
        guard CMSampleBufferGetNumSamples(sampleBuffer) > 0 else { return }
        guard let description = CMSampleBufferGetFormatDescription(sampleBuffer),
              let format = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee,
              format.mFormatID == kAudioFormatLinearPCM, format.mSampleRate == 48000,
              format.mChannelsPerFrame == 1, format.mBitsPerChannel == 16, format.mBytesPerFrame == 2,
              format.mFormatFlags & kAudioFormatFlagIsSignedInteger != 0,
              format.mFormatFlags & kAudioFormatFlagIsBigEndian == 0,
              let buffer = CMSampleBufferGetDataBuffer(sampleBuffer) else {
            fail("Unexpected microphone audio format.")
        }
        let length = CMSampleBufferGetNumSamples(sampleBuffer) * 2
        var pcm = Data(count: length)
        let result = pcm.withUnsafeMutableBytes { (destination: UnsafeMutableRawBufferPointer) in
            CMBlockBufferCopyDataBytes(buffer, atOffset: 0, dataLength: length, destination: destination.baseAddress!)
        }
        guard result == kCMBlockBufferNoErr else { fail("Could not read microphone audio.") }
        if !announced {
            announced = true
            writeStatus(["status": "started", "source": "mic", "deviceId": selectedID])
        }
        FileHandle.standardOutput.write(pcm)
    }
}

// MARK: - System Audio

// ScreenCaptureKit supplies Float32 through an AudioBufferList. For planar
// stereo, each buffer is one channel; the stdout/WAV contract is LRLR Int16LE.
enum SystemAudioFormatError: Error {
    case unexpectedFormat
    case invalidBuffers
}

@available(macOS 13.0, *)
func encodeSystemAudio(_ sampleBuffer: CMSampleBuffer, sampleRate: Int, channels: Int)
    throws -> (pcm: Data, squareSum: Float, sampleCount: Int)
{
    let frames = CMSampleBufferGetNumSamples(sampleBuffer)
    let bytesPerSample = MemoryLayout<Float32>.size
    guard frames > 0, channels == 1 || channels == 2,
          let description = CMSampleBufferGetFormatDescription(sampleBuffer),
          let format = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee,
          format.mFormatID == kAudioFormatLinearPCM,
          format.mSampleRate == Double(sampleRate),
          format.mChannelsPerFrame == UInt32(channels),
          format.mBitsPerChannel == 32,
          format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
          format.mFormatFlags & kAudioFormatFlagIsBigEndian == 0 else {
        throw SystemAudioFormatError.unexpectedFormat
    }
    let planar = format.mFormatFlags & kAudioFormatFlagIsNonInterleaved != 0
    let channelsPerBuffer = planar ? 1 : channels
    let stride = bytesPerSample * channelsPerBuffer
    guard format.mBytesPerFrame == UInt32(stride) else {
        throw SystemAudioFormatError.unexpectedFormat
    }

    return try sampleBuffer.withAudioBufferList(flags: .audioBufferListAssure16ByteAlignment) { buffers, _ in
        guard buffers.count == (planar ? channels : 1) else {
            throw SystemAudioFormatError.invalidBuffers
        }
        let sources = try buffers.map { buffer -> UnsafePointer<Float32> in
            guard buffer.mNumberChannels == UInt32(channelsPerBuffer),
                  Int(buffer.mDataByteSize) / stride >= frames,
                  let data = buffer.mData else {
                throw SystemAudioFormatError.invalidBuffers
            }
            return UnsafePointer(data.assumingMemoryBound(to: Float32.self))
        }

        let sampleCount = frames * channels
        var pcm = Data(count: sampleCount * MemoryLayout<Int16>.size)
        var squareSum: Float = 0
        pcm.withUnsafeMutableBytes { (rawBuffer: UnsafeMutableRawBufferPointer) in
            for frame in 0..<frames {
                for channel in 0..<channels {
                    let index = frame * channels + channel
                    let value = planar ? sources[channel][frame] : sources[0][index]
                    let sample = value.isFinite ? max(-1, min(1, value)) : 0
                    let encoded = UInt16(bitPattern: Int16(sample * 32767))
                    rawBuffer[index * 2] = UInt8(truncatingIfNeeded: encoded)
                    rawBuffer[index * 2 + 1] = UInt8(encoded >> 8)
                    squareSum += sample * sample
                }
            }
        }
        return (pcm, squareSum, sampleCount)
    }
}

@available(macOS 13.0, *)
class SystemAudioRecorder: NSObject, SCStreamDelegate, SCStreamOutput {
    private var stream: SCStream?
    private let config: Config
    private var isRunning = false
    private let stdoutHandle = FileHandle.standardOutput
    private var levelAccumulator: Float = 0
    private var levelSampleCount: Int = 0
    private let levelReportInterval: Int

    init(config: Config) {
        self.config = config
        // Report level approximately every 100ms
        self.levelReportInterval = config.sampleRate / 10
        super.init()
    }

    func start() async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(
            false, onScreenWindowsOnly: false
        )

        guard let display = content.displays.first else {
            writeStatus(["error": "No displays found"])
            exit(1)
        }

        let filter = SCContentFilter(
            display: display,
            excludingApplications: [],
            exceptingWindows: []
        )

        let streamConfig = SCStreamConfiguration()
        streamConfig.capturesAudio = true
        streamConfig.excludesCurrentProcessAudio = true
        streamConfig.sampleRate = config.sampleRate
        streamConfig.channelCount = config.channels

        // Minimize video overhead — SCStream requires a display anchor but we
        // only need audio. Use the smallest possible frame at 1 fps.
        streamConfig.width = 2
        streamConfig.height = 2
        streamConfig.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        streamConfig.showsCursor = false

        stream = SCStream(
            filter: filter,
            configuration: streamConfig,
            delegate: self
        )
        try stream?.addStreamOutput(
            self,
            type: .audio,
            sampleHandlerQueue: DispatchQueue(
                label: "audio-capture",
                qos: .userInteractive
            )
        )
        try await stream?.startCapture()
        isRunning = true
        writeStatus(["status": "started"])
    }

    func stop() async {
        guard isRunning else { return }
        isRunning = false
        try? await stream?.stopCapture()
        stream = nil
        writeStatus(["status": "stopped"])
    }

    // MARK: SCStreamOutput

    func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of type: SCStreamOutputType
    ) {
        guard type == .audio, isRunning else { return }

        guard CMSampleBufferGetNumSamples(sampleBuffer) > 0 else { return }
        do {
            let encoded = try encodeSystemAudio(
                sampleBuffer, sampleRate: config.sampleRate, channels: config.channels
            )
            stdoutHandle.write(encoded.pcm)
            levelAccumulator += encoded.squareSum
            levelSampleCount += encoded.sampleCount
        } catch {
            fail("Unexpected system audio format. Restart the recording.")
        }

        // Report audio level periodically
        if levelSampleCount >= levelReportInterval {
            let rms = sqrt(levelAccumulator / Float(levelSampleCount))
            let level = min(1.0, rms * 2.0)
            writeStatus(["level": level])
            levelAccumulator = 0
            levelSampleCount = 0
        }
    }

    // MARK: SCStreamDelegate

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        writeStatus(["error": "Stream stopped: \(error.localizedDescription)"])
        isRunning = false
        exit(1)
    }
}

// MARK: - Main

#if !SYSTEM_AUDIO_TEST
if #available(macOS 13.0, *) {
    let args = CommandLine.arguments.dropFirst()
    if args.contains("--request-microphone") {
        // Never fall through to capture or screen discovery on a malformed request.
        guard args.elementsEqual(["--mic", "--check", "--request-microphone"]),
              AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined else { exit(1) }
        DispatchQueue.global().asyncAfter(deadline: .now() + 23) { exit(1) }
        AVCaptureDevice.requestAccess(for: .audio) { _ in
            print("requested")
            exit(0)
        }
        dispatchMain()
    }
    if args.contains("--permission-status") {
        guard args.elementsEqual(["--mic", "--check", "--permission-status"]) else { exit(1) }
        printPermissionStatus()
        exit(0)
    }
    if args.elementsEqual(["--mic", "--check", "--list-mics"]) {
        listMicrophones()
    }
    let config = parseArgs()

    if config.microphone {
        MicrophoneRecorder().run(config)
    } else if config.deviceLabel != nil || config.deviceID != nil {
        fail("A microphone label requires microphone capture.")
    } else if config.checkOnly {
        Task {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(
                    false, onScreenWindowsOnly: false
                )
                if content.displays.isEmpty {
                    writeStatus(["check": "error", "reason": "No displays found"])
                    exit(1)
                }
                writeStatus(["check": "ok"])
                exit(0)
            } catch {
                writeStatus(["check": "error", "reason": error.localizedDescription])
                exit(1)
            }
        }
        RunLoop.main.run()
    } else {
        let recorder = SystemAudioRecorder(config: config)

        // Handle SIGTERM
        let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        signal(SIGTERM, SIG_IGN)
        termSource.setEventHandler {
            Task {
                await recorder.stop()
                exit(0)
            }
        }
        termSource.resume()

        // Handle SIGINT
        let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
        signal(SIGINT, SIG_IGN)
        intSource.setEventHandler {
            Task {
                await recorder.stop()
                exit(0)
            }
        }
        intSource.resume()

        Task {
            do {
                try await recorder.start()
            } catch {
                writeStatus(["error": error.localizedDescription])
                exit(1)
            }
        }

        RunLoop.main.run()
    }
} else {
    writeStatus(["error": "macOS 13.0 or later is required for system audio capture"])
    exit(1)
}
#endif

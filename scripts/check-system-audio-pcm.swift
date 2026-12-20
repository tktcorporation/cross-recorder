// The build script concatenates this after capture-system-audio.swift for the
// macOS CI check. No capture sessions or recording permissions are needed.
if #available(macOS 13.0, *) {
    func sampleBuffer(_ channels: [[Float32]], rate: Int, planar: Bool) throws -> CMSampleBuffer {
        let frameCount = channels[0].count
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(rate),
                                   channels: AVAudioChannelCount(channels.count), interleaved: !planar)!
        let audio = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frameCount))!
        audio.frameLength = AVAudioFrameCount(frameCount)
        let buffers = UnsafeMutableAudioBufferListPointer(audio.mutableAudioBufferList)
        for frame in 0..<frameCount {
            for channel in channels.indices {
                let buffer = buffers[planar ? channel : 0]
                let destination = buffer.mData!.assumingMemoryBound(to: Float32.self)
                destination[planar ? frame : frame * channels.count + channel] = channels[channel][frame]
            }
        }

        var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: Int32(rate)),
                                        presentationTimeStamp: .zero, decodeTimeStamp: .invalid)
        var result: CMSampleBuffer?
        let status = CMSampleBufferCreate(allocator: kCFAllocatorDefault, dataBuffer: nil,
                                          dataReady: false, makeDataReadyCallback: nil, refcon: nil,
                                          formatDescription: format.formatDescription,
                                          sampleCount: frameCount, sampleTimingEntryCount: 1,
                                          sampleTimingArray: &timing, sampleSizeEntryCount: 0,
                                          sampleSizeArray: nil, sampleBufferOut: &result)
        precondition(status == noErr && result != nil, "Failed to create synthetic sample buffer")
        try result!.setDataBuffer(fromAudioBufferList: audio.audioBufferList,
                                 flags: .audioBufferListAssure16ByteAlignment)
        return result!
    }

    func pcm16(_ bytes: Data) -> [Int16] {
        let octets = Array(bytes)
        return stride(from: 0, to: octets.count, by: 2).map { index in
            Int16(bitPattern: UInt16(octets[index]) | (UInt16(octets[index + 1]) << 8))
        }
    }

    let rate = 48000
    let frameCount = 4800
    let left = (0..<frameCount).map { Float32(sin(2 * Double.pi * 440 * Double($0) / Double(rate)) * 0.8) }
    let right = (0..<frameCount).map { Float32(sin(2 * Double.pi * 660 * Double($0) / Double(rate)) * 0.6) }
    let expected = zip(left, right).flatMap { [Int16($0 * 32767), Int16($1 * 32767)] }

    for planar in [true, false] {
        let input = try sampleBuffer([left, right], rate: rate, planar: planar)
        let encoded = try encodeSystemAudio(input, sampleRate: rate, channels: 2)
        precondition(pcm16(encoded.pcm) == expected, "Stereo channel order, pitch or timing changed")
        precondition(encoded.sampleCount == frameCount * 2)
    }

    let mono = try sampleBuffer([[1.2, -1.2, .nan, .infinity]], rate: rate, planar: false)
    let monoEncoded = try encodeSystemAudio(mono, sampleRate: rate, channels: 1)
    precondition(pcm16(monoEncoded.pcm) == [32767, -32767, 0, 0], "Invalid mono clipping")
    precondition(monoEncoded.squareSum == 2, "Invalid level calculation")

    do {
        _ = try encodeSystemAudio(mono, sampleRate: 44100, channels: 1)
        fatalError("Mismatched rate was accepted without resampling")
    } catch SystemAudioFormatError.unexpectedFormat {}
    do {
        _ = try encodeSystemAudio(mono, sampleRate: rate, channels: 2)
        fatalError("Mismatched channel count was accepted")
    } catch SystemAudioFormatError.unexpectedFormat {}

    print("System audio PCM: planar stereo, interleaved stereo, mono clipping, and format validation passed")
}

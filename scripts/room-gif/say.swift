// GRIMBYTE's voice for the video, the way Chrome on a Mac makes it: Chrome speaks the page's speechSynthesis through
// AVSpeechSynthesizer, and this writes the same utterance to a file instead of the speakers (make.mjs compiles it).
//
//   say --voices                                         the system's voices as JSON: [{ name, lang, voiceURI }]
//   say <voice id> <rate> <pitch> <volume> <out> <text>  one utterance (AVSpeechUtterance's own rate, pitch multiplier
//                                                        and volume) into <out>; prints { sr, words: [{ t, from, len }] },
//                                                        when each word starts (s) and where it is in <text> (UTF-16)
import AVFoundation
import Foundation

let a = CommandLine.arguments
func fail(_ s: String) -> Never {
  FileHandle.standardError.write((s + "\n").data(using: .utf8)!)
  exit(1)
}

if a.count == 2 && a[1] == "--voices" {
  let v = AVSpeechSynthesisVoice.speechVoices().map { ["name": $0.name, "lang": $0.language, "voiceURI": $0.identifier] }
  print(String(data: try! JSONSerialization.data(withJSONObject: v), encoding: .utf8)!)
  exit(0)
}
guard a.count == 7 else { fail("usage: say --voices | say <voice id> <rate> <pitch> <volume> <out> <text>") }
guard let voice = AVSpeechSynthesisVoice(identifier: a[1]) else { fail("no such voice: \(a[1])") }
guard let rate = Float(a[2]), let pitch = Float(a[3]), let volume = Float(a[4]) else { fail("rate, pitch and volume are numbers") }

let u = AVSpeechUtterance(string: a[6])
u.voice = voice
u.rate = rate
u.pitchMultiplier = pitch
u.volume = volume
let synth = AVSpeechSynthesizer()
var file: AVAudioFile?
var rateHz = 0.0
var bytesPerFrame = 4.0
var words: [[String: Any]] = []
var finished = false
synth.write(
  u,
  toBufferCallback: { buffer in
    guard let pcm = buffer as? AVAudioPCMBuffer else { return }
    if pcm.frameLength == 0 {
      finished = true
      return
    }
    if file == nil {
      rateHz = pcm.format.sampleRate
      bytesPerFrame = Double(pcm.format.streamDescription.pointee.mBytesPerFrame)
      file = try! AVAudioFile(forWriting: URL(fileURLWithPath: a[5]), settings: pcm.format.settings, commonFormat: pcm.format.commonFormat, interleaved: pcm.format.isInterleaved)
    }
    try! file!.write(from: pcm)
  },
  toMarkerCallback: { markers in
    for m in markers where m.mark == .word {
      words.append(["byte": m.byteSampleOffset, "from": m.textRange.location, "len": m.textRange.length])
    }
  })
let deadline = Date().addingTimeInterval(60)
while !finished && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
guard file != nil else { fail("no audio for: \(a[6])") }
// a marker's byteSampleOffset is a byte offset into the written audio
let out: [String: Any] = ["sr": rateHz, "words": words.map { ["t": Double($0["byte"] as! Int) / bytesPerFrame / rateHz, "from": $0["from"]!, "len": $0["len"]!] }]
print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!)

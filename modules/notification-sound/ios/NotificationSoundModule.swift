import AVFoundation
import ExpoModulesCore

public class NotificationSoundModule: Module {
  private var audioPlayer: AVAudioPlayer?
  private let convertQueue = DispatchQueue(label: "eu.openmailbox.notificationsound.convert")

  public func definition() -> ModuleDefinition {
    Name("NotificationSound")

    AsyncFunction("importSoundFileAsync") { (sourceUri: String, _filename: String) async throws -> [String: String] in
      let sourceURL: URL
      if let parsed = URL(string: sourceUri), parsed.isFileURL {
        sourceURL = parsed
      } else {
        sourceURL = URL(fileURLWithPath: sourceUri)
      }

      let destFilename = "custom-\(Int(Date().timeIntervalSince1970 * 1000)).caf"
      let backupDir = try self.backupSoundsDirectory()
      let libraryDir = try self.librarySoundsDirectory()
      let tempURL = FileManager.default.temporaryDirectory.appendingPathComponent(destFilename)
      if FileManager.default.fileExists(atPath: tempURL.path) {
        try FileManager.default.removeItem(at: tempURL)
      }

      try await self.convertToNotificationCaf(sourceURL: sourceURL, destURL: tempURL)

      let backupURL = backupDir.appendingPathComponent(destFilename, isDirectory: false)
      let libraryURL = libraryDir.appendingPathComponent(destFilename, isDirectory: false)
      if FileManager.default.fileExists(atPath: backupURL.path) {
        try FileManager.default.removeItem(at: backupURL)
      }
      if FileManager.default.fileExists(atPath: libraryURL.path) {
        try FileManager.default.removeItem(at: libraryURL)
      }

      try FileManager.default.moveItem(at: tempURL, to: backupURL)
      try FileManager.default.copyItem(at: backupURL, to: libraryURL)

      self.cleanupDirectory(backupDir, keeping: destFilename)
      self.cleanupDirectory(libraryDir, keeping: destFilename)

      return [
        "uri": destFilename,
        "filename": destFilename,
      ]
    }

    AsyncFunction("ensureSavedSoundAsync") { (filename: String) throws -> Bool in
      let libraryDir = try self.librarySoundsDirectory()
      let libraryURL = libraryDir.appendingPathComponent(filename, isDirectory: false)
      if FileManager.default.fileExists(atPath: libraryURL.path) {
        return true
      }
      let backupURL = try self.backupSoundsDirectory().appendingPathComponent(filename, isDirectory: false)
      guard FileManager.default.fileExists(atPath: backupURL.path) else {
        return false
      }
      try FileManager.default.copyItem(at: backupURL, to: libraryURL)
      return true
    }

    AsyncFunction("cleanupSoundsAsync") { (keepFilename: String?) throws in
      if let backupDir = try? self.backupSoundsDirectory() {
        self.cleanupDirectory(backupDir, keeping: keepFilename)
      }
      if let libraryDir = try? self.librarySoundsDirectory() {
        self.cleanupDirectory(libraryDir, keeping: keepFilename)
      }
    }

    AsyncFunction("playPreviewAsync") { (filename: String?) throws in
      self.stopActivePreview()
      guard let filename = filename, !filename.isEmpty else { return }

      let libraryURL = try self.librarySoundsDirectory().appendingPathComponent(filename, isDirectory: false)
      let backupURL = try self.backupSoundsDirectory().appendingPathComponent(filename, isDirectory: false)
      let targetURL = FileManager.default.fileExists(atPath: libraryURL.path) ? libraryURL : backupURL
      guard FileManager.default.fileExists(atPath: targetURL.path) else { return }

      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
      try session.setActive(true)

      let player = try AVAudioPlayer(contentsOf: targetURL)
      player.prepareToPlay()
      self.audioPlayer = player
      player.play()
    }

    Function("stopPreview") {
      self.stopActivePreview()
    }

    OnDestroy {
      self.stopActivePreview()
    }
  }

  private func stopActivePreview() {
    audioPlayer?.stop()
    audioPlayer = nil
  }

  private func backupSoundsDirectory() throws -> URL {
    let documentsURL = try FileManager.default.url(
      for: .documentDirectory,
      in: .userDomainMask,
      appropriateFor: nil,
      create: true
    )
    let dir = documentsURL.appendingPathComponent("notification-sounds", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func librarySoundsDirectory() throws -> URL {
    let libraryURL = try FileManager.default.url(
      for: .libraryDirectory,
      in: .userDomainMask,
      appropriateFor: nil,
      create: true
    )
    let dir = libraryURL.appendingPathComponent("Sounds", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func cleanupDirectory(_ dir: URL, keeping keepFilename: String?) {
    guard let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else {
      return
    }
    for file in files {
      let name = file.lastPathComponent
      if name.hasPrefix("custom-") && name != keepFilename {
        try? FileManager.default.removeItem(at: file)
      }
    }
  }

  private func convertToNotificationCaf(sourceURL: URL, destURL: URL) async throws {
    let asset = AVURLAsset(url: sourceURL)
    let tracks = try await asset.loadTracks(withMediaType: .audio)
    guard let audioTrack = tracks.first else {
      throw Exception(
        name: "InvalidAudio",
        description: "No audio track found in selected file",
        code: "ERR_INVALID_AUDIO"
      )
    }

    let duration = try await asset.load(.duration)
    let maxDuration = CMTime(seconds: 29.0, preferredTimescale: 44100)
    let clampedDuration = CMTimeMinimum(duration, maxDuration)
    guard CMTimeGetSeconds(clampedDuration) > 0 else {
      throw Exception(
        name: "InvalidAudio",
        description: "Selected audio file has zero duration",
        code: "ERR_INVALID_AUDIO"
      )
    }

    var channelLayout = AudioChannelLayout()
    channelLayout.mChannelLayoutTag = kAudioChannelLayoutTag_Mono
    let channelLayoutData = Data(bytes: &channelLayout, count: MemoryLayout<AudioChannelLayout>.size)

    let pcmSettings: [String: Any] = [
      AVFormatIDKey: kAudioFormatLinearPCM,
      AVSampleRateKey: 44100.0,
      AVNumberOfChannelsKey: 1,
      AVChannelLayoutKey: channelLayoutData,
      AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsFloatKey: false,
      AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsNonInterleaved: false,
    ]

    let reader = try AVAssetReader(asset: asset)
    reader.timeRange = CMTimeRange(start: .zero, duration: clampedDuration)

    let readerOutput = AVAssetReaderTrackOutput(track: audioTrack, outputSettings: pcmSettings)
    readerOutput.alwaysCopiesSampleData = false
    guard reader.canAdd(readerOutput) else {
      throw Exception(
        name: "AudioConversionFailed",
        description: "Could not read audio track",
        code: "ERR_AUDIO_CONVERSION"
      )
    }
    reader.add(readerOutput)

    let writer = try AVAssetWriter(outputURL: destURL, fileType: .caf)
    let writerInput = AVAssetWriterInput(mediaType: .audio, outputSettings: pcmSettings)
    writerInput.expectsMediaDataInRealTime = false
    guard writer.canAdd(writerInput) else {
      throw Exception(
        name: "AudioConversionFailed",
        description: "Could not write CAF output",
        code: "ERR_AUDIO_CONVERSION"
      )
    }
    writer.add(writerInput)

    guard writer.startWriting(), reader.startReading() else {
      throw writer.error ?? reader.error ?? Exception(
        name: "AudioConversionFailed",
        description: "Could not start audio conversion",
        code: "ERR_AUDIO_CONVERSION"
      )
    }
    writer.startSession(atSourceTime: .zero)

    let queue = convertQueue
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      var finished = false
      writerInput.requestMediaDataWhenReady(on: queue) {
        if finished { return }
        while writerInput.isReadyForMoreMediaData {
          if let sampleBuffer = readerOutput.copyNextSampleBuffer() {
            if !writerInput.append(sampleBuffer) {
              finished = true
              reader.cancelReading()
              writer.cancelWriting()
              continuation.resume(
                throwing: writer.error ?? Exception(
                  name: "AudioConversionFailed",
                  description: "Failed appending audio samples",
                  code: "ERR_AUDIO_CONVERSION"
                )
              )
              return
            }
          } else {
            finished = true
            writerInput.markAsFinished()
            if reader.status == .failed {
              writer.cancelWriting()
              continuation.resume(
                throwing: reader.error ?? Exception(
                  name: "AudioConversionFailed",
                  description: "Failed reading audio samples",
                  code: "ERR_AUDIO_CONVERSION"
                )
              )
              return
            }
            writer.finishWriting {
              if writer.status == .completed {
                continuation.resume()
              } else {
                continuation.resume(
                  throwing: writer.error ?? Exception(
                    name: "AudioConversionFailed",
                    description: "Failed finalizing CAF audio file",
                    code: "ERR_AUDIO_CONVERSION"
                  )
                )
              }
            }
            return
          }
        }
      }
    }
  }
}

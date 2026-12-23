// Reads the text in a Simulator screenshot so CI knows which screen the app reached. Usage: swift ocr.swift image.png
import Foundation
import Vision

let handler = VNImageRequestHandler(url: URL(fileURLWithPath: CommandLine.arguments[1]))
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
try handler.perform([request])
for o in request.results ?? [] { print(o.topCandidates(1).first?.string ?? "") }

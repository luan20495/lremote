// Đọc chữ trong ảnh chụp Simulator, để CI biết app đã vào tới màn hình nào. Chạy: swift ocr.swift anh.png
import Foundation
import Vision

let handler = VNImageRequestHandler(url: URL(fileURLWithPath: CommandLine.arguments[1]))
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
try handler.perform([request])
for o in request.results ?? [] { print(o.topCandidates(1).first?.string ?? "") }

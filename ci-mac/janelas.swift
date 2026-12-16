// Lista as janelas do Mac (dono, PID, título, posição, tamanho), para provar o que está na tela.
// Uso: janelas [todas]   (sem argumento: só as que estão na tela)
import CoreGraphics
import Foundation

let todas = CommandLine.arguments.count > 1 && CommandLine.arguments[1] == "todas"
let opcoes: CGWindowListOption = todas ? [.optionAll] : [.optionOnScreenOnly, .excludeDesktopElements]
let lista = (CGWindowListCopyWindowInfo(opcoes, kCGNullWindowID) as? [[String: Any]]) ?? []
print("pid\tdono\ttitulo\tcamada\tx,y\tlarg x alt\talfa\tna_tela")
for w in lista {
  let dono = w[kCGWindowOwnerName as String] as? String ?? "?"
  let pid = w[kCGWindowOwnerPID as String] as? Int ?? 0
  let titulo = w[kCGWindowName as String] as? String ?? ""
  let camada = w[kCGWindowLayer as String] as? Int ?? 0
  let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
  let alfa = w[kCGWindowAlpha as String] as? Double ?? 1
  let naTela = w[kCGWindowIsOnscreen as String] as? Bool ?? false
  if todas && camada != 0 { continue }
  print("\(pid)\t\(dono)\t\"\(titulo)\"\t\(camada)\t\(b["X"] ?? 0),\(b["Y"] ?? 0)\t\(b["Width"] ?? 0)x\(b["Height"] ?? 0)\t\(alfa)\t\(naTela)")
}

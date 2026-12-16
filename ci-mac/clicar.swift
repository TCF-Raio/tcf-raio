// Clique de mouse de verdade (CGEvent) num ponto da tela. Uso: clicar <x> <y>
import CoreGraphics
import ApplicationServices
import Foundation
let a = CommandLine.arguments
guard a.count == 3, let x = Double(a[1]), let y = Double(a[2]) else { print("uso: clicar x y"); exit(2) }
print("Acessibilidade concedida a este processo: \(AXIsProcessTrusted())")
let p = CGPoint(x: x, y: y)
for tipo in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
  guard let e = CGEvent(mouseEventSource: nil, mouseType: tipo, mouseCursorPosition: p, mouseButton: .left) else { print("evento não criado"); exit(1) }
  e.post(tap: .cghidEventTap)
  usleep(120_000)
}
print("clique enviado em \(x),\(y)")

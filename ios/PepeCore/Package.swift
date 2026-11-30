// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "PepeCore", platforms: [.iOS(.v17), .macOS(.v13)], products: [.library(name: "PepeCore", targets: ["PepeCore"])], targets: [.target(name: "PepeCore"), .testTarget(name: "PepeCoreTests", dependencies: ["PepeCore"])])

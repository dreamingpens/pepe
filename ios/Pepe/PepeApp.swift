import SwiftUI

@main
struct PepeApp: App {
    @StateObject private var library = LibraryStore()
    var body: some Scene {
        WindowGroup { LibraryView().environmentObject(library).tint(Color(red: 0.30, green: 0.41, blue: 0.33)) }
    }
}

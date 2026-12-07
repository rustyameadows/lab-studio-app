import Foundation
import XCTest

nonisolated final class LabStudioUITests: XCTestCase {
    @MainActor func testDemoLibraryWheelEditorAndDeepLinks() throws {
        continueAfterFailure = false
        let demoURL = try XCTUnwrap(ProcessInfo.processInfo.environment["LAB_STUDIO_UI_TEST_DEMO_URL"],
                                   "Start the isolated demo with tests/native/run-phone-ui-smoke.sh.")
        let address = try XCTUnwrap(URLComponents(string: demoURL))
        XCTAssertEqual(address.scheme, "http")
        XCTAssertEqual(address.host, "127.0.0.1")
        XCTAssertTrue((1...65535).contains(address.port ?? 0))

        let app = XCUIApplication()
        // Start disconnected. Preserve the library preference's ability to change during the test.
        app.launchArguments = ["-studioAddress", "", "-studioConnectionMethod", "Studio address"]
        app.launch()

        let studioAddress = app.textFields["studio-address"].firstMatch
        XCTAssertTrue(studioAddress.waitForExistence(timeout: 10), "Expected the native connection screen.")
        studioAddress.tap()
        if !app.keyboards.firstMatch.waitForExistence(timeout: 2) { studioAddress.tap() }
        studioAddress.typeText(demoURL)
        let connect = app.buttons["Connect"].firstMatch
        XCTAssertTrue(connect.waitForExistence(timeout: 4))
        if !connect.isHittable { app.scrollViews.firstMatch.swipeUp() }
        connect.tap()
        XCTAssertTrue(app.staticTexts["Filament library"].firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "12 spools")).firstMatch.exists)

        let libraryView = app.buttons["filament-library-view"].firstMatch
        XCTAssertTrue(libraryView.waitForExistence(timeout: 4))
        if libraryView.label != "Spool color wheel" {
            libraryView.tap()
            let wheel = app.buttons["Spool color wheel"].firstMatch
            if !wheel.waitForExistence(timeout: 2) {
                let submenu = app.buttons["Library view"].firstMatch
                XCTAssertTrue(submenu.waitForExistence(timeout: 4))
                submenu.tap()
            }
            XCTAssertTrue(wheel.waitForExistence(timeout: 4))
            wheel.tap()
        }

        let colors = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "spool-color-sector-"))
        XCTAssertTrue(colors.firstMatch.waitForExistence(timeout: 6), "Expected the native color wheel controls.")
        let sector = try XCTUnwrap(colors.allElementsBoundByIndex.first { $0.isHittable && !$0.isSelected })
        sector.tap()
        XCTAssertTrue(sector.isSelected, "The chosen sector should become the wheel's selection.")

        app.buttons["Add filament"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Add filament"].firstMatch.waitForExistence(timeout: 8))
        let name = app.textFields["Color or spool name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 4))
        name.tap()
        name.typeText("Simulator Smoke Blue")
        let material = app.textFields["filament-material"].firstMatch
        XCTAssertTrue(material.waitForExistence(timeout: 4))
        material.tap()
        material.typeText("PLA")
        let save = app.buttons["Save"].firstMatch
        XCTAssertTrue(save.isEnabled)
        save.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "13 spools"))
            .firstMatch.waitForExistence(timeout: 10), "Expected the saved filament in the demo library.")

        // URL opening may relaunch the app. Let it restore the Studio saved by Connect.
        app.launchArguments = ["-studioConnectionMethod", "Studio address"]

        // Open the widget's Library URL from inside a pushed Library screen.
        let catalog = app.staticTexts["Filament catalog"].firstMatch
        if !catalog.isHittable { app.scrollViews.firstMatch.swipeDown() }
        XCTAssertTrue(catalog.waitForExistence(timeout: 5))
        catalog.tap()
        XCTAssertTrue(app.navigationBars["Catalog"].firstMatch.waitForExistence(timeout: 10))
        app.open(try XCTUnwrap(URL(string: "labstudio://library")))
        XCTAssertTrue(app.staticTexts["Filament library"].firstMatch.waitForExistence(timeout: 10))

        app.open(try XCTUnwrap(URL(string: "labstudio://bench")))
        XCTAssertTrue(app.navigationBars["Swatch Bench"].firstMatch.waitForExistence(timeout: 10))
        app.open(try XCTUnwrap(URL(string: "labstudio://devices")))
        XCTAssertTrue(app.navigationBars["Devices"].firstMatch.waitForExistence(timeout: 10))

        let printer = app.staticTexts["P1S"].firstMatch
        XCTAssertTrue(printer.waitForExistence(timeout: 5))
        printer.tap()
        XCTAssertTrue(app.navigationBars["P1S"].firstMatch.waitForExistence(timeout: 10))
        app.open(try XCTUnwrap(URL(string: "labstudio://devices")))
        XCTAssertTrue(app.navigationBars["Devices"].firstMatch.waitForExistence(timeout: 10))

        let printerURL = try XCTUnwrap(ProcessInfo.processInfo.environment["LAB_STUDIO_UI_TEST_PRINTER_URL"])
        let selectedPrinter = try XCTUnwrap(URL(string: printerURL))
        app.open(selectedPrinter)
        XCTAssertTrue(app.navigationBars["P2S"].firstMatch.waitForExistence(timeout: 10))
        let foreignPrinter = "labstudio://printer/00000000-0000-0000-0000-000000000000/\(selectedPrinter.lastPathComponent)"
        app.open(try XCTUnwrap(URL(string: foreignPrinter)))
        XCTAssertTrue(app.staticTexts["Printer unavailable"].firstMatch.waitForExistence(timeout: 10))

        app.open(try XCTUnwrap(URL(string: "labstudio://library")))
        XCTAssertTrue(app.staticTexts["Filament library"].firstMatch.waitForExistence(timeout: 10))
    }
}

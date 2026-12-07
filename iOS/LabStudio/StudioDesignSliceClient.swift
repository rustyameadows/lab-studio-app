import Foundation

nonisolated enum StudioDesignSliceClient {
    @concurrent static func slice(_ recipe: StudioFields, with api: StudioAPI) async throws -> StudioDesignToolpath {
        let data = try await api.downloadBinary("design/slice", body: recipe, timeout: 250,
                                                maximumBytes: StudioDesignToolpath.maximumDataSize)
        try Task.checkCancellation()
        return try StudioDesignToolpath(data: data)
    }
}

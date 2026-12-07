import Foundation
import Security
import Testing
@testable import LabStudio

@Test func nearbyPairingMatchesLinuxTranscriptFixture() {
    let studioID = "00000000-0000-4000-8000-000000000001"
    let session = "00000000-0000-4000-8000-000000000002"
    let pin = String(repeating: "11", count: 32)
    let nonce = String(repeating: "22", count: 32)
    let verifier = String(repeating: "33", count: 32)
    let hostNonce = String(repeating: "0a", count: 32)
    let name = "Test Mac"

    let challenge = StudioNearbyTranscript.hex(StudioNearbyTranscript.hash("claim", [verifier]))
    #expect(challenge == "ae7e6b3b6d0234b8ac34d6268d65b46905de2dbc4a8df1f7456b3838262a6d1e")
    let commitment = StudioNearbyTranscript.hex(StudioNearbyTranscript.hash("commit", [studioID, pin, name, nonce, challenge]))
    #expect(commitment == "8a5dfb0c2714364d5d1a874e06a33edb7e84125ee4b252476db0cd125d03a96f")
    #expect(StudioNearbyTranscript.code(studioID: studioID, pin: pin, session: session, name: name,
                                        commitment: commitment, hostNonce: hostNonce, clientNonce: nonce) == "03408")
}

@Test func nearbyPairingPinsTheLinuxCertificatePublicKeyAndChecksTheHostname() throws {
    // Public certificate from the Linux tls_identity generator. Its private key
    // was discarded. A fixed time keeps the test independent of cert rotation.
    let der = try #require(Data(base64Encoded: """
    MIIBfTCCASSgAwIBAgIUEIvmo5JKu9G7e9ql9zkmBHnIG6EwCgYIKoZIzj0EAwIwHzEdMBsGA1UEAwwU
    c3R1ZGlvLWZpeHR1cmUubG9jYWwwHhcNMjYxMjA3MTk1MTQ2WhcNMjcxMjA3MTk1NjQ2WjAfMR0wGwYDVQQD
    DBRzdHVkaW8tZml4dHVyZS5sb2NhbDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABOSB+yjXvNAmE2T6MoEk
    oe3BPzT0OwTusUQDbqC+U0EsfCjvjTdgFkoZstGSmKXblX2C3Tw1lb24igd9GRRaFcajPjA8MCUGA1UdEQQe
    MByCFHN0dWRpby1maXh0dXJlLmxvY2FshwTAqAAMMBMGA1UdJQQMMAoGCCsGAQUFBwMBMAoGCCqGSM49BAMC
    A0cAMEQCIFvZvWQpTCg4YBOQa2H3hnJ6TKDMmhX9u6Ev3jj8QKKzAiB8wFigIbb9Kx8Cnjtxo6NUS+3DIPvE
    /mSQ0EmPIPIeFg==
    """, options: .ignoreUnknownCharacters))
    let leaf = try #require(SecCertificateCreateWithData(nil, der as CFData))
    let expected = "cf63467b3c828102c89d1ec89663695ab4927e9d2d6bf6d53a7852d76535512a"

    func trust(host: String, date: TimeInterval = 1_800_000_000) throws -> SecTrust {
        var result: SecTrust?
        let policy = SecPolicyCreateSSL(true, host as CFString)
        #expect(SecTrustCreateWithCertificates(leaf, policy, &result) == errSecSuccess)
        let value = try #require(result)
        #expect(SecTrustSetVerifyDate(value, Date(timeIntervalSince1970: date) as CFDate) == errSecSuccess)
        return value
    }

    let hostname = try trust(host: "studio-fixture.local")
    #expect(StudioNearbyTLS.pin(for: hostname) == expected)
    #expect(StudioNearbyTLS.accepts(hostname, pin: expected))
    #expect(try StudioNearbyTLS.accepts(trust(host: "192.168.0.12"), pin: expected))
    #expect(try !StudioNearbyTLS.accepts(trust(host: "other.local"), pin: expected))
    #expect(try !StudioNearbyTLS.accepts(trust(host: "studio-fixture.local"), pin: String(repeating: "0", count: 64)))
    #expect(try !StudioNearbyTLS.accepts(trust(host: "studio-fixture.local", date: 1_900_000_000), pin: expected))
}

@Test func nearbyEndpointNormalizesBonjourNamesAndRequiresLocalAddresses() {
    let id = "00000000-0000-4000-8000-000000000001"
    let host = StudioNearbyEndpoint.resolved(name: "Test Studio", studioID: id, host: "STUDIO-FIXTURE.LOCAL.", port: 8767)
    #expect(host?.origin.absoluteString == "https://studio-fixture.local:8767")
    #expect(StudioNearbyEndpoint.resolved(name: "Test Studio", studioID: id, host: "192.168.0.12", port: 8767) != nil)
    #expect(StudioNearbyEndpoint.resolved(name: "Test Studio", studioID: "not-a-uuid", host: "studio.local", port: 8767) == nil)
    #expect(StudioNearbyEndpoint.resolved(name: "Test Studio", studioID: id, host: "studio.example.com", port: 443) == nil)
    #expect(StudioNearbyEndpoint.resolved(name: "Test Studio", studioID: id, host: "8.8.8.8", port: 8767) == nil)
}

@Test func nearbyPairingAllowsOnlyThePinnedLegacyLeafWithMatchingSubjectAndDates() throws {
    let legacy = """
    MIIBaTCCAQ+gAwIBAgIUKEU7+Vm7QHQH2X42PpmYbRfUlKUwCgYIKoZIzj0EAwIwHzEdMBsGA1UEAwwU
    c3R1ZGlvLWZpeHR1cmUubG9jYWwwHhcNMjYxMjA3MTk0OTMyWhcNMjcxMjA3MTk1NDMyWjAfMR0wGwYDVQQD
    DBRzdHVkaW8tZml4dHVyZS5sb2NhbDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABLbyDoyMS+rMaqXLauHA
    eS6lsHDnxOGxiXA71bLPEu/zouKRQn9rtqDs0I0h5sCEjOoodxd7m1mtpgLE5q3tEp2jKTAnMCUGA1UdEQQe
    MByCFHN0dWRpby1maXh0dXJlLmxvY2FshwTAqAAMMAoGCCqGSM49BAMCA0gAMEUCIHhBqZRpmWS9UxBDNUVB
    8CWZ/omv2Hfn+0IDDauvD67wAiEAjMwqr/o8aGR2oPIWGITm2tiUaqLTkiMVp5y/POJsAP4=
    """
    let clientOnly = """
    MIIBfjCCASSgAwIBAgIUStBK3O/k5adPXyncXBA7BZVN5KEwCgYIKoZIzj0EAwIwHzEdMBsGA1UEAwwUc3R1ZGlv
    LWZpeHR1cmUubG9jYWwwHhcNMjYxMjA3MTk1NTI1WhcNMjcxMjA3MjAwMDI1WjAfMR0wGwYDVQQDDBRzdHVkaW8t
    Zml4dHVyZS5sb2NhbDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABEMjOrt69bgV2kBdqXDccDQKgDJ5ZMkyUImPps
    MFXJp583ydj/mbiUFMxwriYQwJzLMG5oyRUhe5sEdIfEtfDQijPjA8MCUGA1UdEQQeMByCFHN0dWRpby1maXh0dXJl
    LmxvY2FshwTAqAAMMBMGA1UdJQQMMAoGCCsGAQUFBwMCMAoGCCqGSM49BAMCA0gAMEUCIQCmVJMmjAIvQMf3YR+UWau
    W0hIrrSIcUMT3FFE5K0je4wIgZC63H05RJMq273tIcxTPiY9FumAh09mdb4p6iTvPq40=
    """

    func trust(_ certificate: String, _ host: String, date: TimeInterval = 1_800_000_000) throws -> SecTrust {
        let der = try #require(Data(base64Encoded: certificate, options: .ignoreUnknownCharacters))
        let leaf = try #require(SecCertificateCreateWithData(nil, der as CFData))
        var result: SecTrust?
        let policy = SecPolicyCreateSSL(true, host as CFString)
        #expect(SecTrustCreateWithCertificates(leaf, policy, &result) == errSecSuccess)
        let value = try #require(result)
        #expect(SecTrustSetVerifyDate(value, Date(timeIntervalSince1970: date) as CFDate) == errSecSuccess)
        return value
    }

    let name = "studio-fixture.local"
    let pin = "c1b1e68c8f0de8a06ac857db8b011752cd10d47b3dbe4cfa500356f8f7c0873c"
    let ip = "192.168.0.12"
    #expect(try StudioNearbyTLS.accepts(trust(legacy, name), pin: pin, host: name))
    #expect(try StudioNearbyTLS.accepts(trust(legacy, ip), pin: pin, host: ip))
    #expect(try !StudioNearbyTLS.accepts(trust(legacy, name), pin: pin))
    #expect(try !StudioNearbyTLS.accepts(trust(legacy, "different.local"), pin: pin, host: "different.local"))
    #expect(try !StudioNearbyTLS.accepts(trust(legacy, "192.168.0.13"), pin: pin, host: "192.168.0.13"))
    #expect(try !StudioNearbyTLS.accepts(trust(legacy, name, date: 1_900_000_000), pin: pin, host: name))
    #expect(try !StudioNearbyTLS.accepts(trust(legacy, name, date: 1_700_000_000), pin: pin, host: name))
    let clientTrust = try trust(clientOnly, name)
    let clientPin = try #require(StudioNearbyTLS.pin(for: clientTrust))
    #expect(!StudioNearbyTLS.accepts(clientTrust, pin: clientPin, host: name))
}

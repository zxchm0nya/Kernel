// Windows 11 desktop verification. Only an explicit Verified result unlocks Kernel.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Security.Credentials.UI.h>
#include <userconsentverifierinterop.h>
#include <string_view>

using namespace winrt;
using namespace Windows::Security::Credentials::UI;
using Operation = Windows::Foundation::IAsyncOperation<UserConsentVerificationResult>;

static bool verified = false;
static bool finished = false;
static LRESULT CALLBACK WindowProc(HWND window, UINT message, WPARAM w, LPARAM l) {
    if (message == WM_DESTROY) {
        PostQuitMessage(1);
        return 0;
    }
    return DefWindowProcW(window, message, w, l);
}

static fire_and_forget Verify(HWND window, bool probe) {
    try {
        const auto status = co_await UserConsentVerifier::CheckAvailabilityAsync();
        if (status == UserConsentVerifierAvailability::Available) {
            if (probe) {
                verified = true;
            } else {
                const auto factory = get_activation_factory<UserConsentVerifier, IUserConsentVerifierInterop>();
                hstring prompt = L"Kernel";
                Operation operation{nullptr};
                check_hresult(factory->RequestVerificationForWindowAsync(
                    window, reinterpret_cast<HSTRING>(get_abi(prompt)), guid_of<Operation>(), put_abi(operation)));
                verified = (co_await operation) == UserConsentVerificationResult::Verified;
            }
        }
    } catch (...) { verified = false; }
    finished = true;
    PostQuitMessage(0);
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR command, int) {
    try {
        const std::wstring_view arg(command);
        const bool probe = arg == L"availability";
        if (!probe && arg != L"verify") return 1;
        init_apartment(apartment_type::single_threaded);
        WNDCLASSW wc{};
        wc.lpfnWndProc = WindowProc;
        wc.hInstance = instance;
        wc.lpszClassName = L"KernelConsent";
        if (!RegisterClassW(&wc)) return 1;
        HWND window = CreateWindowW(wc.lpszClassName, L"Kernel", WS_CAPTION | WS_SYSMENU,
            CW_USEDEFAULT, CW_USEDEFAULT, 320, 100, nullptr, nullptr, instance, nullptr);
        if (!window) return 1;
        if (!probe) {
            ShowWindow(window, SW_SHOW);
            SetForegroundWindow(window);
        }
        Verify(window, probe);
        MSG msg{};
        while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        return finished && verified ? 0 : 1;
    } catch (...) { return 1; }
}

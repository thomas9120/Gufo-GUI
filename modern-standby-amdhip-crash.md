# Idle `0xC0000005` Crash in `amdhip64_7.dll` Under Windows Modern Standby

**Date investigated:** 2026-12-17  
**Incident timestamp:** 2026-12-16 ~21:55 local time  
**Status:** Diagnosed; workaround identified (disable Windows Modern Standby)

---

## Summary

After ~1 hour of idle time following the last chat completion (`20:55:52` → `21:55:23`), `gufo serve` terminated with an unhandled access violation (`0xC0000005`) on an internal worker thread inside `amdhip64_7.dll`.

The crash is **not** caused by inference or KV-cache activity. It occurs when `gufo`'s 5-second idle GPU health probe (`DeviceProbe::Poll()` → `hipMemsetAsync`) runs while Windows is in **Modern Standby (S0 Low Power Idle)**: WDDM invalidates or fails a GPU memory map (`PAL GpuMemory->Map() failed!`), and AMD's ROCclr `pal::KernelBlitManager::fillBuffer` passes the invalid pointer straight to `memcpy` without a null check.

---

## Environment

- **GPU:** AMD Radeon(TM) 8060S Graphics (Strix Halo, unified memory)
- **AMD Display Driver:** `32.0.32031.5009` (2026-12-12)
- **HIP Runtime DLL:** `gufo\build\windows-release\amdhip64_7.dll` (File/Product Version `10.0.3581.0`, 16,555,520 bytes)
- **Windows Power Configuration (`powercfg /a`, `powercfg /q`):**
  - Available sleep states: `Standby (S0 Low Power Idle) Network Connected`, `Hibernate`
  - Firmware does **not** support S1/S2/S3 sleep
  - Active scheme (`Balanced`): AC `STANDBYIDLE` = `0` (Never), AC `VIDEOIDLE` = `900s` (15 minutes)

---

## Observed Crash Trace

```text
Exception Code: 0xC0000005
0x00007FFB765990C7, C:\P2027\Gufo-GUI\gufo\build\windows-release\amdhip64_7.dll(0x00007FFB75D40000) + 0x8590C7 byte(s), hsa_system_get_major_extension_table() + 0x3AC827 byte(s)
0x00007FFB761C5734, C:\P2027\Gufo-GUI\gufo\build\windows-release\amdhip64_7.dll(0x00007FFB75D40000) + 0x485734 byte(s), hipProfilerRegisterChunkCallbackExt() + 0xE5C34 byte(s)
0x00007FFB761B0CD4, C:\P2027\Gufo-GUI\gufo\build\windows-release\amdhip64_7.dll(0x00007FFB75D40000) + 0x470CD4 byte(s), hipProfilerRegisterChunkCallbackExt() + 0xD11D4 byte(s)
0x00007FFB761B4912, C:\P2027\Gufo-GUI\gufo\build\windows-release\amdhip64_7.dll(0x00007FFB75D40000) + 0x474912 byte(s), hipProfilerRegisterChunkCallbackExt() + 0xD4E12 byte(s)
0x00007FFB7613E863, C:\P2027\Gufo-GUI\gufo\build\windows-release\amdhip64_7.dll(0x00007FFB75D40000) + 0x3FE863 byte(s), hipProfilerRegisterChunkCallbackExt() + 0x5ED63 byte(s)
0x00007FFB7613E941, C:\P2027\Gufo-GUI\gufo\build\windows-release\amdhip64_7.dll(0x00007FFB75D40000) + 0x3FE941 byte(s), hipProfilerRegisterChunkCallbackExt() + 0x5EE41 byte(s)
0x00007FFB7614FC89, C:\P2027\Gufo-GUI\gufo\build\windows-release\amdhip64_7.dll(0x00007FFB75D40000) + 0x40FC89 byte(s), hipProfilerRegisterChunkCallbackExt() + 0x70189 byte(s)
0x00007FFB7611B35F, C:\P2027\Gufo-GUI\gufo\build\windows-release\amdhip64_7.dll(0x00007FFB75D40000) + 0x3DB35F byte(s), hipProfilerRegisterChunkCallbackExt() + 0x3B85F byte(s)
0x00007FFC3FD9DDA7, C:\WINDOWS\System32\KERNEL32.DLL(0x00007FFC3FD70000) + 0x2DDA7 byte(s), BaseThreadInitThunk() + 0x17 byte(s)
0x00007FFC42199C6C, C:\WINDOWS\SYSTEM32\ntdll.dll(0x00007FFC420D0000) + 0xC9C6C byte(s), RtlUserThreadStart() + 0x2C byte(s)
```

---

## Root Cause Analysis

### 1. Actual Call Stack in `amdhip64_7.dll`
Because `amdhip64_7.dll` ships without a PDB, the stack walker displays the nearest preceding exported symbol (`hsa_system_get_major_extension_table`, `hipProfilerRegisterChunkCallbackExt`), which is unrelated to the crash.

Resolving the exact `.pdata` function boundaries and referenced `.rdata` source paths in `amdhip64_7.dll` yields the real call chain:

| Frame | RVA | Function Range (`.pdata`) | Resolved ROCclr Function / Source File |
|---|---|---|---|
| 7 → 4 | `+0x3DB35F` → `+0x3FE863` | `0x3DB350..0x3FE906` | ROCclr async command-queue worker thread (`rocclr/platform/commandqueue.cpp`) |
| 3 → 2 | `+0x474912` → `+0x470CD4` | `0x474700..0x470D99` | `pal::VirtualGPU::submitFillMemory` (`rocclr/device/pal/palvirtual.cpp`) |
| 1 | `+0x485734` | `0x485380..0x48636D` | `pal::KernelBlitManager::fillBuffer` (`rocclr/device/pal/palblit.cpp`) |
| 0 | `+0x8590C7` | `0x858FB0..0x85961D` | `memcpy` 1-byte store: `movzx ecx, byte ptr [rdx]; mov byte ptr [rax], cl` |

Inside `pal::KernelBlitManager::fillBuffer` (`+0x4856E8..+0x485734`):
1. Calls `+0x4A3E70` (`rocclr/device/pal/palconstbuf.cpp`) to sub-allocate a 256-byte view from the `VirtualGPU`'s 3-slot `ConstantBuffer` ring for the fill pattern.
2. Calls `+0x464B80` (`pal::Resource::map` in `rocclr/device/pal/palresource.cpp`) to CPU-map the view.
   - Underneath, `+0x464450` invokes `Pal::IGpuMemory::Map()` (error string `"PAL GpuMemory->Map() failed!"`).
   - When `Map()` fails and returns `0`, `+0x464CD6..+0x464CE1` still adds the view's byte offset (`[rbx+78h]`) to `rax`, producing either `0` or a small unmapped address (e.g., `0x100`, `0x200`) that bypasses `map()`'s own null check.
3. **`fillBuffer` never checks whether `map()` succeeded** and passes `rax` directly as the destination to `memcpy(dst, pattern, patternSize)` (`+0x48572C..+0x48572F`).
4. For `patternSize == 1`, `memcpy` executes the 1-byte copy path and faults at `+0x8590C7` (`mov byte ptr [rax], cl`) with `0xC0000005`.

### 2. Trigger in `gufo`
While idle (no active/queued requests), `gufo`'s text scheduler (`gufo/src/serving/text/text_generation_scheduler.cpp:2704-2751`) runs `PollDevice()` every **5 seconds** (`device_probe_interval`).

`DeviceProbe::Poll()` (`gufo/src/ext/device_probe.cpp:48-68`) executes:

```cpp
hipMemsetAsync(impl_->probe_buffer_, 0, sizeof(std::uint32_t),
               impl_->probe_stream_)
```

This is the only `hipMemsetAsync` in `gufo` that runs while idle. Because `hipMemsetAsync` takes a 1-byte fill value, it submits a `FillMemory` command with `patternSize = 1` onto `probe_stream_`, hitting the exact `submitFillMemory` → `fillBuffer` → 1-byte `memcpy` crash site.

### 3. Windows Modern Standby Correlation
The Windows System Event Log showed no GPU TDR (`amdkmdag`) or `LiveKernelReports` dump, but recorded:
- `2026-12-16 21:16:04` — `Microsoft-Windows-Kernel-Power` Event 506: *"The system is entering Modern Standby (Reason: Idle Timeout)"*
- `2026-12-16 22:47:44` — `Microsoft-Windows-Kernel-Power` Event 507: *"The system is exiting Modern Standby (Reason: Input Mouse)"*

Even though AC **Sleep after** (`STANDBYIDLE`) was set to `0` (Never), AC **Turn off display after** (`VIDEOIDLE`) was set to `15 minutes` (`900s`). On Modern Standby (S0ix) Windows systems, turning off the display automatically enters Modern Standby. Background timers continued firing intermittently for ~39 minutes (`21:16` → `21:55`) until WDDM evicted/invalidated the mapping or failed `IGpuMemory::Map()`, causing `amdhip64_7.dll` to crash instead of returning a HIP error that `DeviceProbe` could catch as `device_lost`.

---

## Other Log Items Verified as Benign / Unrelated

- **`20:55:20` `event=frontier_capture_refused reason=headroom`**: Expected headroom guard (`gufo/src/serving/text/component_text_cache.cpp:3776-3780`); live frontier remains valid.
- **`20:55:52` `request=r40838 ... outcome=disconnected finish=cancelled`**: Client closed the SSE stream after 172 generated tokens (21,141 / 21,162 cached tokens), followed by normal disk-cache admission eviction (`event=disk_entry_evicted reason=admission`).
- **Request IDs incrementing ~117/min between `GET /v1/models` lines**: Normal; `Gufo-GUI` (`tools/gui/launcher_process.py:346-365`) polls `/metrics` (~1/s) and status/health, which `gufo/src/serving/api/api_routes.cpp:1992-1997` suppresses from `INFO` logs.
- **`rss_mib=0 host_available_mib=0`**: Separate minor Windows gap; `Logger::MemoryStatus()` (`gufo/src/runtime/logging/logging.cpp:165-171`) reads Linux `/proc/self/status` and `/proc/meminfo`, so it always logs `0` on Windows.

---

## Potential Resolutions

### 1. Windows System Workarounds (Immediate)

#### Option A (Recommended): Disable Modern Standby via Registry
Allows the monitor to still turn off after 15 minutes without entering Modern Standby. Because firmware on this machine does not support S3, the **Sleep** option will be removed (leaving **Hibernate** and **Shut down**).

Run in an **Administrator PowerShell**, then **reboot**:
```powershell
reg add "HKLM\SYSTEM\CurrentControlSet\Control\Power" /v PlatformAoAcOverride /t REG_DWORD /d 0 /f
```

Verify after reboot:
```powershell
powercfg /a
```
(`Standby (S0 Low Power Idle)` should no longer appear.)

To revert later (and reboot):
```powershell
reg delete "HKLM\SYSTEM\CurrentControlSet\Control\Power" /v PlatformAoAcOverride /f
```

#### Option B: Keep Modern Standby Enabled, Disable AC Display Timeout
Prevents idle display-off from triggering Modern Standby while plugged in (requires manually turning off the monitor or using a blank screensaver):
```powershell
powercfg /change monitor-timeout-ac 0
```

### 2. Potential `gufo` Code Mitigations (If Revisiting Later)

1. **Avoid `hipMemsetAsync` in `DeviceProbe::Poll()` (`gufo/src/ext/device_probe.cpp:55`)**:
   - Replacing `hipMemsetAsync` with a device-to-device `hipMemcpyAsync` between two preallocated 4-byte device buffers (or a trivial no-op HIP kernel) avoids `pal::KernelBlitManager::fillBuffer`'s CPU `ConstantBuffer::map()` → `memcpy` path entirely.
2. **Prevent idle standby while `gufo serve` is running on Windows**:
   - Investigate Windows power-request APIs (`PowerCreateRequest` / `SetThreadExecutionState`), keeping in mind that on S0ix systems `ES_SYSTEM_REQUIRED` alone may still permit screen-off Modern Standby unless display sleep is also managed or Modern Standby is disabled.
3. **Optional cleanup — Windows memory telemetry (`gufo/src/runtime/logging/logging.cpp:165-171`)**:
   - Use `GetProcessMemoryInfo` and `GlobalMemoryStatusEx` on Windows so `rss_mib` and `host_available_mib` report real values instead of `0`.

### 3. Upstream ROCm / ROCclr Bug Report Details
- **Component:** `rocm-systems` → `projects/clr/rocclr`
- **Issue 1 (`rocclr/device/pal/palblit.cpp`):** `pal::KernelBlitManager::fillBuffer` calls `map()` on the `ConstantBuffer` view and passes the returned pointer to `memcpy` without checking for `nullptr` (or failure).
- **Issue 2 (`rocclr/device/pal/palresource.cpp`):** `pal::Resource::map` adds the sub-allocation/view offset (`offset_`) to the return value of `mapMem()` (`Pal::IGpuMemory::Map()`) even when `mapMem()` fails and returns `nullptr`, turning a null failure into a non-null bogus low address (`0 + offset_`).

/**
 * Ported from deepseek-harness packages/subprocess/win32-process/src/process.ts
 * (MIT License, Copyright (c) 2026 DeepSeek). VibeHarness: kill-on-close Job 包装。
 */

import * as abi from "./abi.js";
import {
  allocUint32,
  decodeUint32,
  freeNative,
  isNullPtr,
  throwLastError,
  throwWin32,
  type NativePtr,
  type Win32Bindings,
} from "./ffi.js";

/** 创建 KILL_ON_JOB_CLOSE 的匿名 Job：最后一个句柄关闭时整棵树被杀。 */
export function createKillOnCloseJob(api: Win32Bindings): NativePtr {
  const job = api.createJobObjectW(null, null);
  if (isNullPtr(job)) throwLastError(api, "CreateJobObjectW");
  const information = Buffer.alloc(abi.JOBOBJECT_EXTENDED_LIMIT_SIZE);
  information.writeUInt32LE(
    abi.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    abi.JOBOBJECT_EXTENDED_LIMIT_FLAGS_OFFSET,
  );
  if (
    api.setInformationJobObject(
      job,
      abi.JobObjectExtendedLimitInformation,
      information,
      information.length,
    ) === 0
  ) {
    const win32Code = api.getLastError();
    api.closeHandle(job);
    throwWin32(api, "SetInformationJobObject", win32Code);
  }
  return job;
}

/** 等子进程退出并关闭进程句柄；返回完整 32 位退出码。 */
export async function waitForProcessExit(
  api: Win32Bindings,
  processHandle: NativePtr,
  isCancelled?: () => boolean,
): Promise<number> {
  let exitCodeSlot: NativePtr | undefined;
  try {
    let terminatedForCancellation = false;
    while (true) {
      if (isCancelled?.() && !terminatedForCancellation) {
        // Terminating the root process lets the caller close its kill-on-close
        // Job handle, which then terminates every descendant before ACL cleanup.
        if (api.terminateProcess(processHandle, 130) === 0) {
          const errorCode = api.getLastError();
          if (errorCode !== abi.ERROR_ACCESS_DENIED) {
            throwWin32(api, "TerminateProcess", errorCode, "cancel sandboxed command");
          }
        }
        terminatedForCancellation = true;
      }
      const wait = api.waitForSingleObject(
        processHandle,
        isCancelled === undefined ? abi.INFINITE : 100,
      );
      if (wait === abi.WAIT_OBJECT_0) break;
      if (isCancelled !== undefined && wait === abi.WAIT_TIMEOUT) continue;
      if (wait === 0xffffffff) throwLastError(api, "WaitForSingleObject");
      throw new Error(`WaitForSingleObject returned unexpected status ${wait}`);
    }
    exitCodeSlot = allocUint32();
    if (api.getExitCodeProcess(processHandle, exitCodeSlot) === 0) {
      throwLastError(api, "GetExitCodeProcess");
    }
    return isCancelled?.() ? 130 : decodeUint32(exitCodeSlot);
  } finally {
    freeNative(exitCodeSlot);
    api.closeHandle(processHandle);
  }
}

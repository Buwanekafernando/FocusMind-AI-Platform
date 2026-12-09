import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import useCamera from './useCamera';

describe('useCamera lifecycle', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('requests video only when enabled and cleans up a late permission result', async () => {
    let resolvePermission;
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }] };
    const getUserMedia = vi.fn(() => new Promise((resolve) => { resolvePermission = resolve; }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const videoRef = { current: document.createElement('video') };
    const { rerender } = renderHook(({ enabled }) => useCamera({ enabled, videoRef }), { initialProps: { enabled: false } });
    expect(getUserMedia).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    rerender({ enabled: false });
    await act(async () => resolvePermission(stream));
    expect(stop).toHaveBeenCalledOnce();
    expect(getUserMedia.mock.calls[0][0].audio).toBe(false);
  });

  it('reports permission failure without a stream', async () => {
    const onUnavailable = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockRejectedValue(Object.assign(new Error(), { name: 'NotAllowedError' })) } });
    const videoRef = { current: document.createElement('video') };
    renderHook(() => useCamera({ enabled: true, videoRef, onUnavailable }));
    await waitFor(() => expect(onUnavailable).toHaveBeenCalledWith('permission-denied', expect.stringMatching(/permission was denied/i)));
  });
});

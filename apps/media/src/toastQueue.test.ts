import { describe, expect, it } from "vitest";
import { MAX_TOASTS, pushToast } from "./toastQueue";

describe("pushToast", () => {
  it("keeps everything while there is room", () => {
    expect(pushToast([], 1)).toEqual({ ids: [1], dropped: [] });
    expect(pushToast([1, 2], 3)).toEqual({ ids: [1, 2, 3], dropped: [] });
  });
  it("pushes the oldest out when full, and says which ones, so their timers can be cancelled", () => {
    expect(MAX_TOASTS).toBe(3);
    expect(pushToast([1, 2, 3], 4)).toEqual({ ids: [2, 3, 4], dropped: [1] });
    expect(pushToast([1, 2, 3, 4, 5], 6)).toEqual({ ids: [4, 5, 6], dropped: [1, 2, 3] });
  });
  it("respects another limit", () => {
    expect(pushToast([1], 2, 1)).toEqual({ ids: [2], dropped: [1] });
  });
});

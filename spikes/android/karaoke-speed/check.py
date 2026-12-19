# The desktop's answer for the test piece, and how far the phone's answer is from it.
#
#   python check.py reference <model.onnx> <input.bin> <reference.bin>
#       Runs the model with ONNX Runtime on this computer's processor, at full precision: the
#       same numbers desktop karaoke computes.
#   python check.py compare <reference.bin> <phone.bin>
#       How much quieter the difference is than the music itself, in decibels.
import sys

import numpy as np

SHAPE = (1, 4, 2560, 256)


def load(path):
    return np.fromfile(path, dtype="<f4").reshape(SHAPE)


if sys.argv[1] == "reference":
    import onnxruntime as ort

    session = ort.InferenceSession(sys.argv[2], providers=["CPUExecutionProvider"])
    out = session.run(None, {"input": load(sys.argv[3])})[0]
    out.astype("<f4").tofile(sys.argv[4])
    print("reference saved:", sys.argv[4])
elif sys.argv[1] == "compare":
    ref, got = load(sys.argv[2]).astype(np.float64), load(sys.argv[3]).astype(np.float64)
    diff = got - ref
    if not np.any(got):
        print("the output is all zeros: the run did not compute it")
    elif not np.any(diff):
        print("identical")
    else:
        snr = 10 * np.log10(np.sum(ref**2) / np.sum(diff**2))
        print(f"difference is {snr:.1f} dB below the music; largest single difference "
              f"{np.max(np.abs(diff)):.2e} (the music's largest value is {np.max(np.abs(ref)):.2e})")

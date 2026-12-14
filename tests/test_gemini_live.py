import struct
import unittest
from scripts.check_gemini_live import decode_reply


class PlaybackTests(unittest.TestCase):
    def test_extracts_pcm_across_multiple_frames(self):
        pcm = b"\x11\x00" * 2400
        frame = struct.pack("<cI", b"A", len(pcm)) + pcm
        self.assertEqual(decode_reply(frame + frame), pcm * 2)

    def test_rejects_silence_invalid_and_partial_frames(self):
        for data in [b"", b"A", b"A\x02\x00\x00\x00\xff", b"A\x01\x00\x00\x00\xff",
                     struct.pack("<cI", b"A", 4800) + bytes(4800),
                     struct.pack("<cI", b"Z", 4800) + b"v" * 4800]:
            with self.subTest(length=len(data)), self.assertRaises(ValueError):
                decode_reply(data)

"""Small T01001 fixtures. No downloads or precomputed data required."""
import importlib
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from population_group_sources import extract_detail
model = importlib.import_module("generate-population-groups")


def entry(code, value):
    fields = "-888888888,X" if value is None else f"{value},"
    return f"TRACT,17031340400,1400000US17031340400,17,{code},{fields}\n".encode()


class AsianSuppressionTest(unittest.TestCase):
    def test_separate_withheld_if_paired_from_absent_and_released(self):
        rows = [entry(3821, 1303), entry(3764, None), entry(3782, 63),
                entry(3838, 142), entry(3793, 112), entry(3850, 135)]
        for source in (rows, reversed(rows)):
            self.assertEqual(extract_detail(source)["14000US17031340400"],
                             {3821: 1303, 3782: 63, 3793: 112})

    def test_tract_3404(self):
        detail = extract_detail([entry(3764, None), entry(3765, None),
                                 entry(3782, 63), entry(3821, 1303), entry(3822, 1266)])
        base = [1844, 106, 258, 48, 2, 1404]
        previous = [1353, 65, 31, 0, 2]
        prior = [0, 0, 0, 0, 0, [1, 1, 1, 0, 0]]
        for d, paired in [(detail["14000US17031340400"], True), ({3782: 63}, False)]:
            mix = model.dhca_mix(d, base, 1407, previous, prior)
            self.assertEqual(bool(mix[4] & model.PAIRED_ASIAN), paired)
            self.assertEqual(mix[5][0], 1303 if paired else 93)
            row = model.profile_row(base, mix)
            self.assertEqual(sum(row[:9]), 1844)
            self.assertEqual(row[9], 1404)
            if paired:
                self.assertEqual(row[:3], [1301, 90, 13])

    def test_reserve_known_counts_and_scale_only_proxies(self):
        result = model.fit_withheld({3821: 200, 3765: 100, 3838: 100,
                                     3793: 120, 3807: 55, 3772: 25}, 400)
        self.assertEqual(result, {3764: 150, 3781: 50})

    def test_hmong_and_vietnamese_stay_inside_their_source_regions(self):
        detail = {3764: 150, 3765: 100, 3781: 100, 3793: 200, 3797: 120, 3823: 55, 3861: 90}
        base = [500, 0, 0, 0, 0, 500]
        prior = [0, 0, 0, 0, 0, [1, 1, 1, 0, 0]]
        mix = model.dhca_mix(detail, base, 500, None, prior)
        row = model.profile_row(base, mix)
        self.assertEqual(row[:3], [180, 100, 170])
        self.assertEqual(row[8], 50)


if __name__ == "__main__":
    unittest.main()

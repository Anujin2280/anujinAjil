import unittest
from unittest.mock import patch

import numpy as np

from .cleanup import Bubble, clean_dialogue, retouch, safe_mask


class CleanupProtectionTests(unittest.TestCase):
    def setUp(self):
        self.original = np.full((120, 160, 4), 208, dtype=np.uint8)
        self.original[44:72, 38:65, :3] = 18  # Dialogue ink.
        self.original[44:72, 80:105, :3] = 39  # SFX crossing the balloon.
        box = (18, 16, 128, 96)
        mask = np.full((80, 110), 255, dtype=np.uint8)
        allowed = safe_mask(box, mask, [(80, 44, 105, 72)], self.original.shape)
        self.bubbles = [Bubble(box, allowed, [(36, 42, 68, 74)])]

    def test_automatic_segmentation_is_clipped_to_allowed_pixels(self):
        image = self.original.copy()
        with patch("backend.cleanup.glyph_mask", side_effect=lambda crop: np.full(crop.shape[:2], 255, np.uint8)):
            self.assertEqual(len(clean_dialogue(image, self.bubbles)), 1)
        self.assertTrue(np.any(image[44:72, 38:65] != self.original[44:72, 38:65]))
        np.testing.assert_array_equal(image[:, 80:], self.original[:, 80:])
        np.testing.assert_array_equal(image[:, :, 3], self.original[:, :, 3])

    def test_manual_tools_refuse_sfx_seeds(self):
        for mode in ("wand", "heal", "brush"):
            with self.subTest(mode=mode):
                image = self.original.copy()
                self.assertEqual(retouch(image, self.bubbles, mode, [(90, 57)], 25), "protected")
                np.testing.assert_array_equal(image, self.original)

    def test_stroke_crossing_sfx_leaves_sfx_unchanged(self):
        image = self.original.copy()
        with patch("backend.cleanup.lama_inpaint", side_effect=lambda rgb, mask: rgb.__setitem__(mask > 0, 208)):
            self.assertEqual(retouch(image, self.bubbles, "brush", [(45, 57), (110, 57)], 15), "changed")
        np.testing.assert_array_equal(image[44:72, 80:105], self.original[44:72, 80:105])

    def test_heal_can_enter_the_bubble_from_outside(self):
        image = self.original.copy()
        with (
            patch("backend.cleanup.glyph_mask", side_effect=lambda crop: np.zeros(crop.shape[:2], np.uint8)),
            patch("backend.cleanup.lama_inpaint", side_effect=lambda rgb, mask: rgb.__setitem__(mask > 0, 208)),
        ):
            self.assertEqual(retouch(image, self.bubbles, "heal", [(1, 56), (62, 56)], 8), "changed")
        np.testing.assert_array_equal(image[:, :18], self.original[:, :18])
        np.testing.assert_array_equal(image[44:72, 80:105], self.original[44:72, 80:105])

    def test_wand_can_select_missed_ink_in_flat_bubble(self):
        image = self.original.copy()
        bubble = Bubble(self.bubbles[0].box, self.bubbles[0].allowed, [])
        with patch("backend.cleanup.glyph_mask", side_effect=lambda crop: np.zeros(crop.shape[:2], np.uint8)):
            self.assertEqual(retouch(image, [bubble], "wand", [(46, 52)], 22), "changed")
        self.assertTrue(np.all(image[44:72, 38:65, :3] == 208))
        np.testing.assert_array_equal(image[44:72, 80:105], self.original[44:72, 80:105])

    def test_flat_balloon_recovers_ink_outside_the_model_text_box(self):
        image = np.full((180, 260, 4), 252, dtype=np.uint8)
        image[:, 15:18, :3] = 0  # Balloon edge.
        image[70:81, 63:72, :3] = 0  # Short fragment inside model box.
        image[77:90, 200:207, :3] = 0  # Remnant on the other side.
        image[97:111, 167:183, :3] = 0  # SFX, inside a protected mask cutout.
        image[118:131, 126:134, :3] = (232, 128, 20)  # Colorful artwork.
        original = image.copy()
        box = (15, 12, 236, 165)
        allowed = safe_mask(box, np.full((153, 221), 255, np.uint8), [(167, 97, 183, 111)], image.shape)
        with patch("backend.cleanup.glyph_mask", side_effect=lambda crop: np.zeros(crop.shape[:2], np.uint8)):
            regions = clean_dialogue(image, [Bubble(box, allowed, [(59, 65, 76, 85)])])
        self.assertEqual(len(regions), 1)
        self.assertTrue(np.all(image[70:81, 63:72, :3] == 252))
        self.assertTrue(np.all(image[77:90, 200:207, :3] == 252))
        np.testing.assert_array_equal(image[:, :18], original[:, :18])
        np.testing.assert_array_equal(image[97:111, 167:183], original[97:111, 167:183])
        np.testing.assert_array_equal(image[118:131, 126:134], original[118:131, 126:134])


class BubbleLayoutTests(unittest.TestCase):
    def test_matching_cut_balloon_merges_but_shifted_and_plain_seams_do_not(self):
        import cv2
        from .cleanup import has_cut_bubble

        image = np.full((280, 360, 3), 64, dtype=np.uint8)
        cv2.ellipse(image, (180, 140), (97, 62), 0, 0, 360, (0, 0, 0), -1)
        cv2.ellipse(image, (180, 140), (94, 59), 0, 0, 360, (255, 255, 255), -1)
        self.assertTrue(has_cut_bubble(image, 140))
        shifted = image.copy()
        shifted[140:] = np.roll(shifted[140:], 32, axis=1)
        self.assertFalse(has_cut_bubble(shifted, 140))
        self.assertFalse(has_cut_bubble(np.full_like(image, 255), 140))
        cv2.rectangle(image, (70, 70), (290, 210), (255, 255, 255), -1)
        self.assertFalse(has_cut_bubble(image, 140))

    def test_linked_balloon_restores_two_regions_without_editing_pixels(self):
        import cv2
        from .cleanup import clean_dialogue_result, detect_dialogue, linked_region_placements

        mask = np.zeros((414, 458), dtype=np.uint8)
        cv2.ellipse(mask, (175, 106), (124, 79), 0, 0, 360, 255, -1)
        cv2.ellipse(mask, (289, 273), (157, 120), 0, 0, 360, 255, -1)
        image = np.full((414, 458, 4), 252, dtype=np.uint8)
        image[:, :, 3] = 255
        image[cv2.dilate(mask, np.ones((3, 3), dtype=np.uint8)) > 0, :3] = 24
        image[mask > 0, :3] = 252
        original = image.copy()
        with patch("backend.cleanup.session"), patch("backend.cleanup.layout", return_value=[]), \
                patch("backend.cleanup.BubbleSegmenter.segment", return_value=[]):
            bubbles = detect_dialogue(image[:, :, :3].copy())
        self.assertEqual(len(bubbles), 2)
        regions, changed = clean_dialogue_result(image, bubbles)
        self.assertFalse(changed)
        np.testing.assert_array_equal(image, original)
        self.assertEqual(len(regions), 2)
        self.assertLess(regions[0]["y"] + regions[0]["h"], regions[1]["y"])
        for region in regions:
            x, y, w, h = (region[key] for key in ("x", "y", "w", "h"))
            self.assertTrue(np.all(mask[y:y+h, x:x+w]))
        self.assertEqual(len(linked_region_placements(bubbles, (191, 158, 315, 265))), 2)

    def test_a_balloon_tail_does_not_create_a_second_lobe(self):
        import cv2
        from .cleanup import split_overlapping_outline

        mask = np.zeros((240, 360), dtype=np.uint8)
        cv2.ellipse(mask, (175, 95), (135, 67), 0, 0, 360, 255, -1)
        cv2.fillConvexPoly(mask, np.array([(121, 147), (183, 152), (113, 218)], dtype=np.int32), 255)
        self.assertIsNone(split_overlapping_outline(mask))

    def test_narrow_connected_balloon_cleans_both_text_areas_into_two_regions(self):
        import cv2
        from .cleanup import clean_dialogue_result

        mask = np.zeros((126, 246), dtype=np.uint8)
        cv2.circle(mask, (64, 62), 46, 255, -1)
        cv2.circle(mask, (180, 62), 46, 255, -1)
        cv2.rectangle(mask, (96, 54), (145, 70), 255, -1)
        image = np.full((126, 246, 4), 252, dtype=np.uint8)
        image[47:65, 41:68, :3] = 20
        image[48:67, 173:196, :3] = 22
        image[4:14, 10:30, :3] = 28
        original = image.copy()
        balloon = Bubble((0, 0, 246, 126), mask, [(39, 46, 70, 67), (171, 47, 198, 69)])
        with patch("backend.cleanup.glyph_mask", side_effect=lambda crop: np.full(crop.shape[:2], 255, np.uint8)):
            regions, changed = clean_dialogue_result(image, [balloon])
        self.assertTrue(changed)
        self.assertEqual(len(regions), 2)
        self.assertTrue(np.all(image[47:65, 41:68, :3] == 252))
        self.assertTrue(np.all(image[48:67, 173:196, :3] == 252))
        np.testing.assert_array_equal(image[mask == 0], original[mask == 0])

    def test_two_centers_split_a_shared_outline_when_auto_split_is_uncertain(self):
        import cv2
        from .cleanup import clicked_bubble_outlines, guided_bubble_placements, split_overlapping_outline

        mask = np.zeros((280, 440), dtype=np.uint8)
        for x in (149, 268):
            cv2.ellipse(mask, (x, 128), (120, 75), 0, 0, 360, 255, -1)
        rgb = np.full((280, 440, 3), 252, dtype=np.uint8)
        rgb[cv2.dilate(mask, np.ones((5, 5), dtype=np.uint8)) > 0] = 12
        rgb[mask > 0] = 252
        original = rgb.copy()
        centers = [(268, 128), (149, 128)]
        self.assertIsNone(split_overlapping_outline(mask))
        outlines = list(clicked_bubble_outlines(rgb, centers))
        placements = guided_bubble_placements(outlines, centers)
        self.assertEqual(len(placements), 2)
        self.assertLessEqual(placements[1]["x"] + placements[1]["w"], placements[0]["x"])
        for placement, (cx, cy) in zip(placements, centers):
            x, y, w, h = (placement[key] for key in ("x", "y", "w", "h"))
            self.assertTrue(x <= cx < x + w and y <= cy < y + h)
            self.assertTrue(np.all(mask[y:y+h, x:x+w]))
        np.testing.assert_array_equal(rgb, original)
        self.assertEqual(guided_bubble_placements(outlines, [(149, 128), (150, 129)]), [])
        self.assertEqual(guided_bubble_placements(outlines, [(149, 128), (5, 5)]), [])

    def test_high_scoring_empty_shapes_and_textured_art_do_not_create_regions(self):
        import cv2
        from types import SimpleNamespace
        from .cleanup import Detection, detect_dialogue

        box = (18, 18, 142, 112)
        mask = np.zeros((94, 124), dtype=np.uint8)
        cv2.ellipse(mask, (62, 47), (59, 44), 0, 0, 360, 255, -1)
        detection = SimpleNamespace(bbox=box, score=.98, mask_crop=mask)
        rng = np.random.default_rng(2)
        art = rng.integers(0, 256, (130, 160, 3), dtype=np.uint8)
        for layout in ([], [Detection((58, 45, 104, 73), 1, .85)]):
            with patch("backend.cleanup.session"), patch("backend.cleanup.layout", return_value=layout), \
                    patch("backend.cleanup.BubbleSegmenter.segment", return_value=[detection]):
                self.assertEqual(detect_dialogue(art), [])

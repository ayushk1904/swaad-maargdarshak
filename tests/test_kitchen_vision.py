import base64
import io
import unittest

from kitchen_vision import Detection, build_inventory, decode_browser_frame


class CameraFrames(unittest.TestCase):
    def test_decodes_valid_jpeg_and_rejects_arbitrary_inputs(self):
        from PIL import Image
        image = Image.new('RGB', (64, 32), 'red')
        output = io.BytesIO()
        image.save(output, format='JPEG')
        frame = decode_browser_frame('data:image/jpeg;base64,' + base64.b64encode(output.getvalue()).decode())
        self.assertEqual(frame.shape, (32, 64, 3))
        for invalid in ['https://example.com/camera.jpg', 'data:image/svg+xml;base64,YQ==', 'data:image/jpeg;base64,!!!']:
            with self.assertRaises(ValueError):
                decode_browser_frame(invalid)

    def test_rejects_oversized_decoded_images(self):
        from PIL import Image
        output = io.BytesIO()
        Image.new('RGB', (4000, 3100)).save(output, format='PNG')
        with self.assertRaisesRegex(ValueError, '12 megapixels'):
            decode_browser_frame('data:image/png;base64,' + base64.b64encode(output.getvalue()).decode())

    def test_inventory_keeps_categories_and_counts_instances(self):
        detections = [Detection('tomato', 'ingredient', 0.7, (1, 2, 3, 4)),
                      Detection('tomato', 'ingredient', 0.6, (5, 6, 7, 8)),
                      Detection('plate', 'utensil', 0.5, (9, 10, 11, 12))]
        self.assertEqual(build_inventory(detections), [
            {'label': 'tomato', 'category': 'ingredient', 'visible_count': 2},
            {'label': 'plate', 'category': 'utensil', 'visible_count': 1}])


if __name__ == '__main__':
    unittest.main()

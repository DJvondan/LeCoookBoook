from pathlib import Path
import sys
import warnings

from PIL import Image, ImageOps


def optimize_photo(source, destination):
    Image.MAX_IMAGE_PIXELS = 30_000_000
    with warnings.catch_warnings():
        warnings.simplefilter('error', Image.DecompressionBombWarning)
        with Image.open(source, formats=['JPEG', 'PNG', 'WEBP', 'AVIF']) as original:
            if original.format == 'WEBP' and original.is_animated:
                # Keep animation in existing WebP photos.
                destination.write_bytes(source.read_bytes())
                return
            image = ImageOps.exif_transpose(original)
            image.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
            has_alpha = 'A' in image.getbands() or 'transparency' in image.info
            image = image.convert('RGBA' if has_alpha else 'RGB')
            image.save(destination, 'WEBP', quality=80, method=4)


if __name__ == '__main__':
    optimize_photo(Path(sys.argv[1]), Path(sys.argv[2]))

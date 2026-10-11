"""Bounded preparation for documents, screenshots, photos and scanned PDFs."""
import base64
import io
import math
from pathlib import Path

WIDTH = 2400
HEIGHT = 2400
OVERLAP = 180
MAX_HEIGHT = HEIGHT * 3 - OVERLAP * 2


def images(image):
    from PIL import Image
    scale = min(1, WIDTH / image.width, MAX_HEIGHT / image.height)
    if scale < 1:
        image = image.resize((max(1, round(image.width * scale)), max(1, round(image.height * scale))), Image.Resampling.LANCZOS)
    count = min(3, max(1, math.ceil((image.height - OVERLAP) / (HEIGHT - OVERLAP))))
    height = math.ceil((image.height + OVERLAP * (count - 1)) / count)
    output = []
    for index in range(count):
        top = index * (height - OVERLAP)
        part = image.crop((0, top, image.width, min(image.height, top + height)))
        stream = io.BytesIO()
        part.save(stream, format='JPEG', quality=95, subsampling=0)
        output.append(base64.b64encode(stream.getvalue()).decode())
    return output


def opaque(image):
    from PIL import Image, ImageOps
    oriented = ImageOps.exif_transpose(image)
    if 'A' in oriented.getbands() or 'transparency' in oriented.info:
        rgba = oriented.convert('RGBA')
        return Image.alpha_composite(Image.new('RGBA', rgba.size, 'white'), rgba).convert('RGB')
    return oriented.convert('RGB')


def prepare_file(path, start, end, *, max_text):
    import resource
    resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024, 768 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (30, 30))
    raw = Path(path).read_bytes()
    if not raw or len(raw) > 20 * 1024 * 1024:
        raise ValueError('Файл пустой или больше 20 МБ')
    if start < 1 or end < start or end - start >= 3:
        raise ValueError('Выбрать от одной до трёх страниц')
    from PIL import Image
    if raw.startswith(b'%PDF-'):
        import pymupdf
        with pymupdf.open(stream=raw, filetype='pdf') as doc:
            if doc.needs_pass:
                raise ValueError('PDF защищён паролем')
            if end > len(doc):
                raise ValueError(f'В PDF {len(doc)} страниц')
            pages = []
            for number in range(start, end + 1):
                page = doc[number - 1]
                text = page.get_text('text', sort=True).strip()
                readable = sum(c.isalnum() for c in text)
                if text and (not page.get_images() or readable >= 60) and text.count('\ufffd') <= len(text) / 50:
                    pages.append({'page': number, 'text': text[:max_text], 'truncated': len(text) > max_text})
                    continue
                width, height = page.rect.width, page.rect.height
                if not width or not height:
                    raise ValueError('Пустая страница PDF')
                scale = min(3, WIDTH / width, MAX_HEIGHT / height)
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), colorspace=pymupdf.csRGB, alpha=False)
                image = Image.frombytes('RGB', (pix.width, pix.height), pix.samples)
                pages.append({'page': number, 'images': images(image)})
            return {'pages': pages, 'total_pages': len(doc)}
    with Image.open(io.BytesIO(raw)) as original:
        if original.width * original.height > 30_000_000:
            raise ValueError('Изображение больше 30 мегапикселей. Сначала уменьшить его')
        if start != 1 or end != 1:
            raise ValueError('Для изображения выбрать страницу 1')
        return {'pages': [{'page': 1, 'images': images(opaque(original))}], 'total_pages': 1}

"""Bounded preparation for documents, screenshots, photos and scanned PDFs."""
import base64
import io
import math
import json
import subprocess
import sys
import threading
from pathlib import Path

WIDTH = 2400
HEIGHT = 2400
OVERLAP = 180
MAX_HEIGHT = HEIGHT * 3 - OVERLAP * 2
PREPARATION_LOCK = threading.Lock()


def worker(command, timeout):
    # One decoding process at a time; AI requests can continue independently.
    with PREPARATION_LOCK:
        try:
            result = subprocess.run(command, capture_output=True, timeout=timeout, check=False)
        except subprocess.TimeoutExpired:
            raise ValueError('Подготовка файла заняла слишком много времени. Выбрать одну страницу PDF или уменьшить файл и повторить.') from None
        except OSError:
            raise ValueError('Не удалось запустить подготовку файла. Повторить попытку.') from None
    if result.returncode or len(result.stdout) > 16 * 1024 * 1024:
        raise ValueError('Не удалось подготовить файл. Выбрать меньше страниц или уменьшить файл.')
    try:
        value = json.loads(result.stdout)
    except (ValueError, UnicodeError):
        raise ValueError('Не удалось прочитать результат подготовки файла.') from None
    if not isinstance(value, dict):
        raise ValueError('Не удалось прочитать результат подготовки файла.')
    if value.get('error'):
        raise ValueError(value['error'])
    return value


def prepare(path, start=1, end=1, *, max_text=20000):
    with Path(path).open('rb') as source:
        pdf = source.read(5) == b'%PDF-'
    return worker([sys.executable, str(Path(__file__).resolve()), '--prepare', str(path), str(start), str(end), str(max_text)], 120 if pdf else 45)


def pdf_images(page, pymupdf):
    width, height = page.rect.width, page.rect.height
    if not width or not height:
        raise ValueError('Пустая страница PDF')
    scale = min(3, WIDTH / width, MAX_HEIGHT / height)
    pixels = math.ceil(height * scale)
    count = min(3, max(1, math.ceil((pixels - OVERLAP) / (HEIGHT - OVERLAP))))
    tile_height = math.ceil((pixels + OVERLAP * (count - 1)) / count)
    output = []
    for index in range(count):
        top = index * (tile_height - OVERLAP)
        bottom = min(pixels, top + tile_height)
        clip = pymupdf.Rect(page.rect.x0, page.rect.y0 + top / scale, page.rect.x1, min(page.rect.y1, page.rect.y0 + bottom / scale))
        pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=clip, colorspace=pymupdf.csRGB, alpha=False)
        output.append(base64.b64encode(pix.tobytes('jpeg', jpg_quality=95)).decode())
        del pix
    return output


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
    oriented = ImageOps.exif_transpose(image) if image.getexif().get(274, 1) in range(2, 9) else image
    if 'A' in oriented.getbands() or 'transparency' in oriented.info:
        rgba = oriented.convert('RGBA')
        return Image.alpha_composite(Image.new('RGBA', rgba.size, 'white'), rgba).convert('RGB')
    return oriented if oriented.mode == 'RGB' else oriented.convert('RGB')


def prepare_file(path, start, end, *, max_text):
    import resource
    resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024, 768 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (30, 30))
    path = Path(path)
    size = path.stat().st_size
    if not size or size > 20 * 1024 * 1024:
        raise ValueError('Файл пустой или больше 20 МБ')
    if start < 1 or end < start or end - start >= 3:
        raise ValueError('Выбрать от одной до трёх страниц')
    from PIL import Image
    with path.open('rb') as source:
        pdf = source.read(5) == b'%PDF-'
    if pdf:
        import pymupdf
        with pymupdf.open(str(path)) as doc:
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
                try:
                    pages.append({'page': number, 'images': pdf_images(page, pymupdf)})
                finally:
                    pymupdf.TOOLS.store_shrink(100)
            return {'pages': pages, 'total_pages': len(doc)}
    with Image.open(path) as original:
        if original.width * original.height > 30_000_000:
            raise ValueError('Изображение больше 30 мегапикселей. Сначала уменьшить его')
        if start != 1 or end != 1:
            raise ValueError('Для изображения выбрать страницу 1')
        original.draft('RGB', (WIDTH, MAX_HEIGHT))
        return {'pages': [{'page': 1, 'images': images(opaque(original))}], 'total_pages': 1}


if __name__ == '__main__' and len(sys.argv) == 6 and sys.argv[1] == '--prepare':
    try:
        value = prepare_file(sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), max_text=int(sys.argv[5]))
    except MemoryError:
        value = {'error': 'Недостаточно памяти для подготовки файла. Выбрать одну страницу или уменьшить изображение.'}
    except Exception as error:
        value = {'error': str(error) if isinstance(error, ValueError) else 'Не удалось подготовить файл. Проверить формат и выбранные страницы.'}
    print(json.dumps(value, ensure_ascii=False))

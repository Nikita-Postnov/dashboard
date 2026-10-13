"""Actual decoding of ordinary documents, coloured screenshots and sparse PDF scans."""
import base64
import io

import pymupdf
from PIL import Image, ImageDraw

import attachment_text as OCR
from test_record_features import records, add_file
from test_creation_attachments import attachment_client  # noqa: F401 - required by records fixture


def decoded(value):
    return Image.open(io.BytesIO(base64.b64decode(value)))


def test_long_document_preserves_both_edges_and_original_small_text(tmp_path):
    image = Image.new('RGB',(900,7200),'white')
    draw = ImageDraw.Draw(image)
    for y in range(0,7200,40):
        draw.text((15,y),'Document paragraph 123.45',fill='black')
    draw.rectangle((0,7170,899,7199),fill='blue')
    path = tmp_path/'document.png'; image.save(path)
    result = OCR.prepare(path)
    parts = [decoded(value) for value in result['pages'][0]['images']]
    assert len(parts) == 3 and min(part.width for part in parts) > 800
    r,g,b = parts[-1].getpixel((400,parts[-1].height-10))
    assert b > 200 and r < 25 and g < 25  # Generic OCR keeps coloured text, unlike receipt enhancement.
    assert sum(part.height for part in parts)-360 == 6840


def test_transparent_and_rotated_screenshots_are_oriented_on_white(tmp_path):
    transparent = tmp_path/'transparent.png'
    Image.new('RGBA',(300,100),(0,0,0,0)).save(transparent)
    image = decoded(OCR.prepare(transparent)['pages'][0]['images'][0])
    assert image.getpixel((100,50)) == (255,255,255)
    rotated = tmp_path/'rotated.jpg';exif=Image.Exif();exif[274]=6
    Image.new('RGB',(300,100),'white').save(rotated,exif=exif)
    image=decoded(OCR.prepare(rotated)['pages'][0]['images'][0])
    assert image.size == (100,300)


def test_sparse_pdf_text_layer_does_not_hide_full_scan(tmp_path):
    buffer=io.BytesIO();Image.new('RGB',(900,3000),'white').save(buffer,format='PNG')
    with pymupdf.open() as document:
        page=document.new_page(width=300,height=1000)
        page.insert_image(page.rect,stream=buffer.getvalue())
        page.insert_text((10,20),'1')
        document.new_page().insert_text((10,20),'Ordinary digital document')
        path=tmp_path/'scan.pdf';document.save(path)
    result=OCR.prepare(path,1,2)
    assert len(result['pages'][0]['images']) >= 2
    assert result['pages'][1]['text'] == 'Ordinary digital document'


def test_document_endpoint_sends_ordered_tiles_and_remains_review_only(records, monkeypatch):
    client,notes,*_=records
    buffer=io.BytesIO();Image.new('RGB',(900,7200),'white').save(buffer,format='PNG')
    url=add_file(records,'document.png',buffer.getvalue(),'image/png')
    before=notes.read_bytes();seen=[]
    def vision(images,env):
        seen.append(images)
        return 'Письмо\nСозвон с папой в пятницу\nНЕ ЧЕК','synthetic'
    monkeypatch.setattr(OCR,'vision',vision)
    result=client.post(url,json={})
    assert result.status_code == 200 and 'Созвон' in result.json()['text']
    assert len(seen) == 1 and len(seen[0]) == 3
    assert notes.read_bytes() == before and not OCR.RUNNING

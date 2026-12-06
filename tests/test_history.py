import base64
import io

from PIL import Image

from claude_swarm.history import encode_image, output_images, summarize

ENTRY_OK = {
    "outputs": {"9": {"images": [{"filename": "a.png", "subfolder": "", "type": "output"}]}},
    "status": {"status_str": "success", "completed": True, "messages": [["execution_start", {}]]},
}
ENTRY_ERR = {
    "outputs": {},
    "status": {
        "status_str": "error",
        "completed": False,
        "messages": [
            ["execution_start", {}],
            ["execution_error", {"node_id": "3", "node_type": "KSampler", "exception_message": " boom \n"}],
        ],
    },
}


def test_summarize_success():
    s = summarize(ENTRY_OK)
    assert s == {"status": "success", "completed": True, "errors": [], "outputs": {"9": {"images": 1}}}


def test_summarize_error():
    s = summarize(ENTRY_ERR)
    assert s["status"] == "error"
    assert s["errors"] == [{"node_id": "3", "node_type": "KSampler", "message": "boom"}]


def test_output_images():
    assert output_images(ENTRY_OK) == [{"node_id": "9", "filename": "a.png", "subfolder": "", "type": "output"}]
    assert output_images(ENTRY_ERR) == []


def test_encode_image_downscales_to_jpeg(tmp_path):
    path = tmp_path / "big.png"
    Image.new("RGBA", (2048, 1024), (255, 0, 0, 255)).save(path)
    data = base64.b64decode(encode_image(str(path), max_side=1024))
    assert len(data) < 200_000
    with Image.open(io.BytesIO(data)) as im:
        assert im.format == "JPEG"
        assert im.size == (1024, 512)
        assert im.mode == "RGB"

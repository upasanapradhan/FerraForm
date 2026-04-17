import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from urllib import request as urllib_request
from urllib.error import URLError

import cv2
import numpy as np

SERVER_URL = 'http://localhost:3000/pieces'
STREAM_PORT = 8080
FRAME_RATE = 15
POST_INTERVAL_SECONDS = 0.5

latest_frame = None
latest_lock = threading.Lock()
latest_pieces = []
pieces_lock = threading.Lock()
stop_event = threading.Event()


def capture_loop():
    global latest_frame, latest_pieces

    capture = cv2.VideoCapture(0)
    capture.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
    capture.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)

    if not capture.isOpened():
                print('Unable to open camera index 0')
                stop_event.set()
                return

    hsv_lower = np.array([5, 35, 45], dtype=np.uint8)
    hsv_upper = np.array([35, 180, 210], dtype=np.uint8)
    min_area = 20.0
    frame_delay = 1.0 / FRAME_RATE

    while not stop_event.is_set():
        started = time.time()
        ok, frame = capture.read()
        if not ok:
            time.sleep(frame_delay)
            continue

        blurred = cv2.GaussianBlur(frame, (5, 5), 0)
        hsv = cv2.cvtColor(blurred, cv2.COLOR_BGR2HSV)
        mask = cv2.inRange(hsv, hsv_lower, hsv_upper)
        mask = cv2.medianBlur(mask, 5)
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        pieces = []
        for contour in contours:
            area = cv2.contourArea(contour)
            if area < min_area:
                continue
            moments = cv2.moments(contour)
            if not moments['m00']:
                continue
            center_x = int(moments['m10'] / moments['m00'])
            center_y = int(moments['m01'] / moments['m00'])
            pieces.append({'x': center_x, 'y': center_y})
            cv2.circle(frame, (center_x, center_y), 5, (0, 255, 0), 2)

        with latest_lock:
            latest_frame = frame.copy()
        with pieces_lock:
            latest_pieces = pieces

        elapsed = time.time() - started
        if elapsed < frame_delay:
            time.sleep(frame_delay - elapsed)

    capture.release()


def post_loop():
    last_post = 0.0
    while not stop_event.is_set():
        now = time.time()
        if now - last_post < POST_INTERVAL_SECONDS:
            time.sleep(0.05)
            continue

        with pieces_lock:
            payload = json.dumps({'pieces': latest_pieces}).encode('utf-8')

        request = urllib_request.Request(
            SERVER_URL,
            data=payload,
            headers={'Content-Type': 'application/json'},
            method='POST'
        )

        try:
            with urllib_request.urlopen(request, timeout=1.5) as response:
                response.read()
        except URLError:
            pass

        last_post = now


def jpeg_bytes(frame):
    ok, buffer = cv2.imencode('.jpg', frame, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    if not ok:
        return None
    return buffer.tobytes()


class FeedHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != '/feed':
            self.send_error(404)
            return

        self.send_response(200)
        self.send_header('Age', '0')
        self.send_header('Cache-Control', 'no-cache, private')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Content-Type', 'multipart/x-mixed-replace; boundary=frame')
        self.end_headers()

        while not stop_event.is_set():
            with latest_lock:
                frame = None if latest_frame is None else latest_frame.copy()
            if frame is None:
                time.sleep(0.1)
                continue

            frame_bytes = jpeg_bytes(frame)
            if frame_bytes is None:
                time.sleep(0.05)
                continue

            try:
                self.wfile.write(b'--frame\r\n')
                self.wfile.write(b'Content-Type: image/jpeg\r\n')
                self.wfile.write(f'Content-Length: {len(frame_bytes)}\r\n\r\n'.encode('utf-8'))
                self.wfile.write(frame_bytes)
                self.wfile.write(b'\r\n')
            except (BrokenPipeError, ConnectionResetError):
                break

    def log_message(self, format, *args):
        return


def main():
    capture_thread = threading.Thread(target=capture_loop, daemon=True)
    post_thread = threading.Thread(target=post_loop, daemon=True)
    capture_thread.start()
    post_thread.start()

    server = ThreadingHTTPServer(('0.0.0.0', STREAM_PORT), FeedHandler)
    print(f'Camera stream listening on http://localhost:{STREAM_PORT}/feed')

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_event.set()
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()

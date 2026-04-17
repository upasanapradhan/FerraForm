module.exports = {
  plotterPort: process.env.PLOTTER_PORT || '/dev/tty.usbserial-0001',
  baudRate: 115200,
  bedWidth: 160, // mm
  bedHeight: 160, // mm
  canvasWidth: 318, // px
  canvasHeight: 424 // px
};

const multer = require("multer");
const path = require("path");

// Allowed MIME types and extensions
const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/jpg"];
const ALLOWED_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];

// Keep total upload under 4 MB to stay safely within AWS Lambda's 6 MB payload limit
const MAX_TOTAL_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_FILES_PER_UPLOAD = 10;

// File filter for security
const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  const mime = file.mimetype.toLowerCase();

  if (ALLOWED_MIME_TYPES.includes(mime) && ALLOWED_EXTENSIONS.includes(ext)) {
    cb(null, true);
  } else {
    cb(
      new Error(
        `Invalid file type '${file.originalname}'. Only JPG, JPEG, PNG, and WEBP image files are allowed.`
      ),
      false
    );
  }
};

/**
 * Multer middleware using in-memory storage.
 * Files are available as req.files[].buffer (not written to disk).
 * Compatible with Render's ephemeral filesystem and AWS Lambda.
 * Max 4MB total per upload request, max 10 files per request.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  limits: {
    fileSize: MAX_TOTAL_UPLOAD_BYTES,
    files: MAX_FILES_PER_UPLOAD,
  },
});

/**
 * Rejects multipart requests whose declared Content-Length or combined file
 * buffer sizes exceed the 4 MB total upload limit.
 */
const enforceTotalUploadLimit = (req, res, next) => {
  const contentLength = Number(req.headers["content-length"]);
  // Allow a small margin (64 KB) for multipart boundary headers when files total <= 4 MB
  if (!isNaN(contentLength) && contentLength > MAX_TOTAL_UPLOAD_BYTES + 64 * 1024) {
    return res.status(400).json({
      success: false,
      error: "Total image upload size exceeds the 4MB limit. Please upload smaller or fewer images.",
      message: "Total image upload size exceeds the 4MB limit. Please upload smaller or fewer images.",
    });
  }

  upload.array("images", MAX_FILES_PER_UPLOAD)(req, res, (err) => {
    if (err) return next(err);

    const totalBytes = (req.files || []).reduce((sum, file) => sum + (file.size || 0), 0);
    if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
      return res.status(400).json({
        success: false,
        error: "Total image upload size exceeds the 4MB limit. Please upload smaller or fewer images.",
        message: "Total image upload size exceeds the 4MB limit. Please upload smaller or fewer images.",
      });
    }

    return next();
  });
};

module.exports = upload;
module.exports.enforceTotalUploadLimit = enforceTotalUploadLimit;
module.exports.MAX_TOTAL_UPLOAD_BYTES = MAX_TOTAL_UPLOAD_BYTES;

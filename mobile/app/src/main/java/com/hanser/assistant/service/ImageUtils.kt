package com.hanser.assistant.service

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.util.Base64
import com.hanser.assistant.model.StagedImage
import com.hanser.assistant.model.shortId
import java.io.ByteArrayOutputStream

object ImageUtils {

    fun bitmapToStagedImage(src: Bitmap, maxWidth: Int = 1080, jpegQuality: Int = 78): StagedImage {
        val scaled = if (src.width > maxWidth) {
            val ratio = maxWidth.toFloat() / src.width.toFloat()
            val newH = maxOf(1, (src.height * ratio).toInt())
            Bitmap.createScaledBitmap(src, maxWidth, newH, true)
        } else {
            src
        }

        val fullOut = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, jpegQuality.coerceIn(30, 95), fullOut)
        val jpegBytes = fullOut.toByteArray()
        val b64 = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)

        // Tiny 180px thumbnail preview for bottom input bar
        val thumbW = minOf(180, scaled.width)
        val thumbH = maxOf(1, (scaled.height * (thumbW.toFloat() / scaled.width.toFloat())).toInt())
        val thumbBmp = Bitmap.createScaledBitmap(scaled, thumbW, thumbH, true)
        val thumbOut = ByteArrayOutputStream()
        thumbBmp.compress(Bitmap.CompressFormat.JPEG, 68, thumbOut)
        val thumbUrl = "data:image/jpeg;base64," + Base64.encodeToString(thumbOut.toByteArray(), Base64.NO_WRAP)
        if (thumbBmp !== scaled) thumbBmp.recycle()

        val w = scaled.width
        val h = scaled.height
        if (scaled !== src) scaled.recycle()

        return StagedImage(
            id = shortId(12),
            jpegBytes = jpegBytes,
            base64 = b64,
            width = w,
            height = h,
            thumbnailDataUrl = thumbUrl
        )
    }

    fun decodeBytesToStaged(rawBytes: ByteArray, maxWidth: Int = 1080, jpegQuality: Int = 78): StagedImage {
        val bmp = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size)
            ?: throw IllegalArgumentException("無法解析選取的圖片格式。")
        return try {
            bitmapToStagedImage(bmp, maxWidth, jpegQuality)
        } finally {
            bmp.recycle()
        }
    }

    /** 64x36 grayscale signature for ultra-fast in-RAM screen change detection. */
    fun computeGrayscaleSignature(jpegBytes: ByteArray): ByteArray {
        val bmp = BitmapFactory.decodeByteArray(jpegBytes, 0, jpegBytes.size) ?: return ByteArray(0)
        val small = Bitmap.createScaledBitmap(bmp, 64, 36, true)
        bmp.recycle()
        val pixels = IntArray(64 * 36)
        small.getPixels(pixels, 0, 64, 0, 0, 64, 36)
        small.recycle()
        val out = ByteArray(pixels.size)
        for (i in pixels.indices) {
            val c = pixels[i]
            val lum = (Color.red(c) * 299 + Color.green(c) * 587 + Color.blue(c) * 114) / 1000
            out[i] = lum.toByte()
        }
        return out
    }

    fun computeSignatureDiff(a: ByteArray?, b: ByteArray?): Double {
        if (a == null || b == null || a.isEmpty() || a.size != b.size) return 1.0
        var sum = 0L
        for (i in a.indices) {
            val va = a[i].toInt() and 0xFF
            val vb = b[i].toInt() and 0xFF
            sum += kotlin.math.abs(va - vb)
        }
        return sum.toDouble() / (255.0 * a.size)
    }
}

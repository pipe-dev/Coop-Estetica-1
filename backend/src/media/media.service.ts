import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'crypto';

const UPLOAD_FOLDER = 'catheryne-rios';

/**
 * Firma subidas directas navegador → Cloudinary.
 * El API secret nunca sale del servidor: el navegador solo recibe una firma de un solo uso.
 */
@Injectable()
export class MediaService {
  createUploadSignature() {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;

    if (!cloudName || !apiKey || !apiSecret) {
      throw new ServiceUnavailableException(
        'Cloudinary no está configurado. Agrega CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY y CLOUDINARY_API_SECRET en Render.',
      );
    }

    const timestamp = Math.floor(Date.now() / 1000);
    // Parámetros firmados en orden alfabético, tal como exige Cloudinary
    const toSign = `folder=${UPLOAD_FOLDER}&timestamp=${timestamp}`;
    const signature = createHash('sha1').update(toSign + apiSecret).digest('hex');

    return { cloudName, apiKey, timestamp, folder: UPLOAD_FOLDER, signature };
  }
}

'use strict';

const { v2: cloudinary } = require('cloudinary');

// Connect to Cloudinary using environment variables.
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

// Check that all required credentials are configured.
function checkCloudinaryConfig() {
  const required = [
    'CLOUDINARY_CLOUD_NAME',
    'CLOUDINARY_API_KEY',
    'CLOUDINARY_API_SECRET'
  ];

  const missing = required.filter(name => !process.env[name]);

  if (missing.length) {
    throw new Error(
      `Missing Cloudinary environment variables: ${missing.join(', ')}`
    );
  }
}

// Upload an image as an authenticated (non-public) Cloudinary asset.
function uploadPrivateImage(buffer, format) {
  checkCloudinaryConfig();

  return new Promise((resolve, reject) => {
    const upload = cloudinary.uploader.upload_stream(
      {
        folder: 'common-gallery/private',
        resource_type: 'image',
        type: 'authenticated',
        format,
        unique_filename: true,
        overwrite: false
      },
      (error, result) => {
        if (error) {
          return reject(error);
        }

        resolve({
          publicId: result.public_id,
          format: result.format,
          width: result.width,
          height: result.height,
          resourceType: result.resource_type,
          type: result.type
        });
      }
    );

    upload.end(buffer);
  });
}

// Generate a temporary URL for retrieving a private image.
// This URL must only be used by the backend, not exposed publicly.
function getPrivateImageUrl(publicId, format) {
  checkCloudinaryConfig();

  if (!publicId || !format) {
    throw new Error('Image ID and format are required.');
  }

  const expiresAt = Math.floor(Date.now() / 1000) + 300;

  return cloudinary.utils.private_download_url(
    publicId,
    format,
    {
      resource_type: 'image',
      type: 'authenticated',
      expires_at: expiresAt,
      attachment: false
    }
  );
}

async function makeImagePublic(publicId) {
  checkCloudinaryConfig();

  const privatePrefix = 'common-gallery/private/';
  const approvedPrefix = 'common-gallery/approved/';

  if (!publicId || !publicId.startsWith(privatePrefix)) {
    throw new Error('Invalid private image ID.');
  }

  // Create a separate ID for the approved image.
  const fileName = publicId.substring(privatePrefix.length);
  const approvedPublicId = approvedPrefix + fileName;

  // Change the asset from authenticated to public delivery.
  const result = await cloudinary.uploader.rename(
    publicId,
    approvedPublicId,
    {
      resource_type: 'image',
      type: 'authenticated',
      to_type: 'upload',
      overwrite: false,
      invalidate: true
    }
  );

  return {
    publicId: result.public_id,
    format: result.format,
    width: result.width,
    height: result.height,
    resourceType: result.resource_type,
    type: result.type
  };
}


// Delete an image from Cloudinary when it is no longer needed.
async function deleteImage(publicId) {
  checkCloudinaryConfig();

  return cloudinary.uploader.destroy(publicId, {
    resource_type: 'image',
    type: 'authenticated',
    invalidate: true
  });
}

module.exports = {
  uploadPrivateImage,
  getPrivateImageUrl,
  makeImagePublic,
  deleteImage
};


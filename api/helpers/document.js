module.exports = {
  assignSchemaFields,
  isSchemaField
};

// Fields that identify and version a document. A request never sets them.
const PROTECTED_FIELDS = ['_id', '__v'];

// Whether a request may set this key on a loaded document: only a field its
// schema defines. Any other key would become a property of the Mongoose
// document object itself, where it can change what save() does.
function isSchemaField(doc, key) {
  return (
    !PROTECTED_FIELDS.includes(key) &&
    // A nested path is listed as 'parent.child': its field is the first part.
    Object.keys(doc.schema.paths).some(path => path.split('.')[0] === key)
  );
}

function assignSchemaFields(doc, data) {
  Object.keys(data).forEach(key => {
    if (isSchemaField(doc, key)) {
      doc[key] = data[key];
    }
  });
}

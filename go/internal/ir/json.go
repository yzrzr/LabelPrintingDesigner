package ir

import "encoding/json"

// MarshalJSON emits only the fields defined for the op type in ir-1.0.json.
func (o Op) MarshalJSON() ([]byte, error) {
	m := map[string]any{"op": o.Op}
	if o.ElementID != "" {
		m["elementId"] = o.ElementID
	}
	if o.Rotation != 0 {
		m["rotation"] = o.Rotation
		m["frame"] = o.Frame
	}
	box := func() { m["x"], m["y"], m["w"], m["h"] = o.X, o.Y, o.W, o.H }
	switch o.Op {
	case "bitmap":
		box()
		m["data"] = o.Data
		if o.Clip != nil {
			m["clip"] = o.Clip
		}
	case "text":
		box()
		if o.Role != "" && o.Role != "text" {
			m["role"] = o.Role
		}
		m["text"] = o.Text
		m["font"] = o.Font
		m["lines"] = o.Lines
		m["lineHeightDots"] = o.LineHeightDots
		if o.LetterSpacingDots != 0 {
			m["letterSpacingDots"] = o.LetterSpacingDots
		}
		if o.Reverse {
			m["reverse"] = true
		}
		if o.Underline {
			m["underline"] = true
		}
		if o.Strikethrough {
			m["strikethrough"] = true
		}
		if o.Raster != nil {
			m["raster"] = o.Raster
		}
	case "barcode":
		box()
		m["symbology"] = o.Symbology
		m["data"] = o.Data
		m["moduleDots"] = o.ModuleDots
		m["bars"] = o.Bars
		m["quietDots"] = o.QuietDots
		m["hri"] = o.HRI
	case "qrcode":
		box()
		m["data"] = o.Data
		m["ecLevel"] = o.ECLevel
		m["version"] = o.Version
		if o.Mask != nil {
			m["mask"] = *o.Mask
		}
		m["size"] = o.Size
		m["quietZone"] = o.QuietZone
		m["moduleDots"] = o.ModuleDots
		m["matrix"] = o.Matrix
	case "line":
		m["x1"], m["y1"], m["x2"], m["y2"] = o.X1, o.Y1, o.X2, o.Y2
		m["thicknessDots"] = o.ThicknessDots
		m["style"] = o.Style
		if len(o.DashDots) > 0 {
			m["dashDots"] = o.DashDots
		}
	case "rect":
		box()
		m["borderDots"] = o.BorderDots
		m["fill"] = o.Fill
		m["radiusDots"] = o.RadiusDots
	}
	return json.Marshal(m)
}
